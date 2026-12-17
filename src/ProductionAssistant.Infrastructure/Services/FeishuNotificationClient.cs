using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using ProductionAssistant.Models;

namespace ProductionAssistant.Services;

public sealed record FeishuRetryAction(
    string Action,
    string? DocumentId,
    string TargetDate,
    IReadOnlyList<string>? BusinessIds = null);

public sealed class FeishuNotificationClient
{
    private const string TokenEndpoint = "https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal";
    private const string MessageEndpoint = "https://open.feishu.cn/open-apis/im/v1/messages";
    public const string RetryCardHint = "软件未在后台运行时，点击重试无响应";

    private static readonly ConcurrentDictionary<string, (string Token, DateTimeOffset ExpiresAt)> TokenCache = new(StringComparer.Ordinal);
    private readonly HttpClient _http;
    private readonly TimeProvider _timeProvider;

    public FeishuNotificationClient(HttpClient? httpClient = null, TimeProvider? timeProvider = null)
    {
        _http = httpClient ?? new HttpClient(new SocketsHttpHandler
        {
            PooledConnectionLifetime = TimeSpan.FromMinutes(2)
        })
        {
            Timeout = TimeSpan.FromSeconds(15)
        };
        _timeProvider = timeProvider ?? TimeProvider.System;
    }

    public static object BuildCardPayload(
        string title,
        string markdownBody,
        string level = "info",
        FeishuRetryAction? retryAction = null)
    {
        var template = level switch
        {
            "error" => "red",
            "warning" => "orange",
            _ => "blue"
        };

        var elements = new List<object>
        {
            new
            {
                tag = "markdown",
                content = markdownBody
            }
        };

        if (retryAction is not null)
        {
            elements.Add(new
            {
                tag = "button",
                text = new { tag = "plain_text", content = "立即重试" },
                type = "primary",
                behaviors = new object[]
                {
                    new
                    {
                        type = "callback",
                        value = new
                        {
                            action = retryAction.Action,
                            documentId = retryAction.DocumentId ?? string.Empty,
                            targetDate = retryAction.TargetDate,
                            businessIds = retryAction.BusinessIds ?? Array.Empty<string>()
                        }
                    }
                }
            });

            elements.Add(new
            {
                tag = "markdown",
                content = $"*{RetryCardHint}*"
            });
        }

        return new
        {
            schema = "2.0",
            config = new { update_multi = true },
            header = new
            {
                title = new { tag = "plain_text", content = title },
                template
            },
            body = new
            {
                direction = "vertical",
                elements
            }
        };
    }

    public async Task<DailyReportSendResult> SendCardAsync(
        NotificationSettings settings,
        string appSecret,
        string title,
        string markdownBody,
        string level = "info",
        FeishuRetryAction? retryAction = null,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(settings);

        var appId = settings.FeishuAppId.Trim();
        var receiveId = settings.FeishuReceiveId.Trim();
        var receiveIdType = NormalizeReceiveIdType(settings.FeishuReceiveIdType);

        if (string.IsNullOrWhiteSpace(appId) || string.IsNullOrWhiteSpace(appSecret) || string.IsNullOrWhiteSpace(receiveId))
            return new(false, "飞书应用凭据或接收目标未配置完整。");

        try
        {
            var token = await GetTenantAccessTokenAsync(appId, appSecret.Trim(), cancellationToken);
            var card = BuildCardPayload(title, markdownBody, level, retryAction);
            var payload = JsonSerializer.Serialize(new
            {
                receive_id = receiveId,
                msg_type = "interactive",
                content = JsonSerializer.Serialize(card)
            });

            var url = $"{MessageEndpoint}?receive_id_type={Uri.EscapeDataString(receiveIdType)}";
            using var request = new HttpRequestMessage(HttpMethod.Post, url)
            {
                Content = new StringContent(payload, Encoding.UTF8, "application/json")
            };
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);

            using var response = await _http.SendAsync(request, cancellationToken);
            var responseText = await response.Content.ReadAsStringAsync(cancellationToken);
            if (!response.IsSuccessStatusCode)
            {
                return new(false, FormatHttpError("发送飞书消息", response.StatusCode, responseText, appSecret, token));
            }

            if (TryParseFeishuError(responseText, out var code, out var msg))
            {
                return new(false, $"飞书消息发送失败（code={code}）：{Redact(msg, appSecret, token)}");
            }

            return new(true, "飞书通知发送成功。");
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception ex)
        {
            return new(false, $"飞书消息发送异常：{Redact(ex.Message, appSecret)}");
        }
    }

    public async Task<string> GetTenantAccessTokenAsync(
        string appId,
        string appSecret,
        CancellationToken cancellationToken = default)
    {
        var cacheKey = ComputeCacheKey(appId, appSecret);
        var now = _timeProvider.GetUtcNow();
        if (TokenCache.TryGetValue(cacheKey, out var cached) && cached.ExpiresAt > now.AddSeconds(120))
        {
            return cached.Token;
        }

        var body = JsonSerializer.Serialize(new
        {
            app_id = appId,
            app_secret = appSecret
        });

        using var request = new HttpRequestMessage(HttpMethod.Post, TokenEndpoint)
        {
            Content = new StringContent(body, Encoding.UTF8, "application/json")
        };

        using var response = await _http.SendAsync(request, cancellationToken);
        var responseText = await response.Content.ReadAsStringAsync(cancellationToken);
        if (!response.IsSuccessStatusCode)
        {
            throw new InvalidOperationException(FormatHttpError("获取飞书令牌", response.StatusCode, responseText, appSecret));
        }

        using var doc = JsonDocument.Parse(responseText);
        var root = doc.RootElement;
        if (root.TryGetProperty("code", out var codeEl) && codeEl.ValueKind == JsonValueKind.Number && codeEl.GetInt32() != 0)
        {
            var msg = root.TryGetProperty("msg", out var msgEl) ? msgEl.GetString() : "未知错误";
            throw new InvalidOperationException($"获取飞书令牌失败（code={codeEl.GetInt32()}）：{Redact(msg ?? string.Empty, appSecret)}");
        }

        var token = root.TryGetProperty("tenant_access_token", out var tokenEl) ? tokenEl.GetString() : null;
        if (string.IsNullOrWhiteSpace(token))
        {
            throw new InvalidOperationException("飞书令牌响应缺少 tenant_access_token。");
        }

        var expireSeconds = root.TryGetProperty("expire", out var expEl) && expEl.TryGetInt32(out var exp)
            ? Math.Max(180, exp)
            : 7200;

        TokenCache[cacheKey] = (token, now.AddSeconds(expireSeconds));
        return token;
    }

    internal static void ClearTokenCache() => TokenCache.Clear();

    public static string NormalizeReceiveIdType(string? value) =>
        string.Equals(value?.Trim(), "open_id", StringComparison.OrdinalIgnoreCase) ? "open_id" : "chat_id";

    private static bool TryParseFeishuError(string responseText, out int code, out string message)
    {
        code = 0;
        message = string.Empty;
        if (string.IsNullOrWhiteSpace(responseText)) return false;

        try
        {
            using var doc = JsonDocument.Parse(responseText);
            var root = doc.RootElement;
            if (root.TryGetProperty("code", out var codeEl) && codeEl.ValueKind == JsonValueKind.Number)
            {
                var numericCode = codeEl.GetInt32();
                if (numericCode != 0)
                {
                    code = numericCode;
                    message = root.TryGetProperty("msg", out var msgEl) ? msgEl.GetString() ?? "飞书接口返回错误" : "飞书接口返回错误";
                    return true;
                }
            }
        }
        catch (JsonException)
        {
            return false;
        }

        return false;
    }

    private static string FormatHttpError(string action, HttpStatusCode statusCode, string responseText, params string[] secrets)
    {
        if (TryParseFeishuError(responseText, out var code, out var msg))
            return $"{action}失败（HTTP {(int)statusCode}，code={code}）：{Redact(msg, secrets)}";

        var snippet = string.IsNullOrWhiteSpace(responseText)
            ? statusCode.ToString()
            : responseText.Length <= 200 ? responseText : responseText[..200];
        return $"{action}失败（HTTP {(int)statusCode}）：{Redact(snippet, secrets)}";
    }

    private static string ComputeCacheKey(string appId, string appSecret)
    {
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes($"{appId}\0{appSecret}")));
        return $"{appId}:{hash}";
    }

    private static string Redact(string text, params string[] secrets)
    {
        if (string.IsNullOrEmpty(text)) return text;
        var result = text;
        foreach (var secret in secrets)
        {
            if (!string.IsNullOrWhiteSpace(secret))
                result = result.Replace(secret, "***", StringComparison.Ordinal);
        }
        return result;
    }
}
