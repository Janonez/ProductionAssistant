using System.Text.Json;
using ProductionAssistant.Models;
using ProductionAssistant.Services;
using Xunit;

namespace ProductionAssistant.Tests;

public sealed class ProductionMessageLexiconStoreTests : IDisposable
{
    private readonly string _tempDir = Path.Combine(
        Path.GetTempPath(),
        "ProductionMessageLexiconStoreTests",
        Guid.NewGuid().ToString("N"));

    public ProductionMessageLexiconStoreTests()
    {
        Directory.CreateDirectory(_tempDir);
    }

    public void Dispose()
    {
        if (Directory.Exists(_tempDir))
            Directory.Delete(_tempDir, recursive: true);
    }

    [Fact]
    public void Load_returns_empty_lexicon_when_file_does_not_exist()
    {
        var store = ProductionMessageLexiconStore.ForDirectory(_tempDir);
        var loaded = store.Load();

        Assert.Equal(1, loaded.SchemaVersion);
        Assert.NotNull(loaded.Aliases);
        Assert.NotNull(loaded.Stopwords);
        Assert.Empty(loaded.Aliases);
        Assert.Empty(loaded.Stopwords);
    }

    [Fact]
    public void Save_and_load_roundtrip_writes_camel_case_json()
    {
        var store = ProductionMessageLexiconStore.ForDirectory(_tempDir);
        var saved = store.Save(new ProductionMessageLexicon
        {
            SchemaVersion = 1,
            Aliases =
            [
                new ProductionAliasEntry
                {
                    Id = "a1",
                    Scope = "project",
                    ContextId = "ctx-1",
                    NormalizedKey = "qd1",
                    RawSample = "青岛1号",
                    TargetId = "rec001",
                    TargetLabelSnapshot = "70126010 - 青岛港 - 岸桥1号",
                    HitCount = 3,
                    CreatedAt = "2026-12-31T00:00:00Z",
                    UpdatedAt = "2026-12-31T00:00:00Z",
                    LastHitAt = "2026-12-31T01:00:00Z"
                }
            ],
            Stopwords =
            [
                new ProductionStopwordEntry
                {
                    Id = "sw1",
                    NormalizedKey = "加急件",
                    RawSample = "加急件",
                    CreatedAt = "2026-12-31T00:00:00Z"
                }
            ]
        });

        Assert.False(string.IsNullOrWhiteSpace(saved.UpdatedAt));
        var rawJson = File.ReadAllText(store.FilePath);
        Assert.Contains("\"schemaVersion\": 1", rawJson, StringComparison.Ordinal);
        Assert.Contains("\"normalizedKey\": \"qd1\"", rawJson, StringComparison.Ordinal);
        Assert.Contains("\"targetLabelSnapshot\":", rawJson, StringComparison.Ordinal);
        Assert.DoesNotContain("\"NormalizedKey\"", rawJson, StringComparison.Ordinal);

        var reloaded = store.Load();
        Assert.Single(reloaded.Aliases);
        Assert.Equal("rec001", reloaded.Aliases[0].TargetId);
        Assert.Equal(3, reloaded.Aliases[0].HitCount);
        Assert.Single(reloaded.Stopwords);
        Assert.Equal("加急件", reloaded.Stopwords[0].NormalizedKey);
    }

    [Fact]
    public void Save_sanitizes_invalid_entries_and_deduplicates_last_write_wins()
    {
        var store = ProductionMessageLexiconStore.ForDirectory(_tempDir);
        var saved = store.Save(new ProductionMessageLexicon
        {
            SchemaVersion = 99,
            Aliases =
            [
                new ProductionAliasEntry
                {
                    Id = "invalid-scope",
                    Scope = "unknown",
                    NormalizedKey = "k1",
                    TargetId = "rec1"
                },
                new ProductionAliasEntry
                {
                    Id = "empty-target",
                    Scope = "project",
                    NormalizedKey = "k2",
                    TargetId = "   "
                },
                new ProductionAliasEntry
                {
                    Id = "",
                    Scope = "PROJECT",
                    ContextId = "  ",
                    NormalizedKey = "x1",
                    RawSample = "旧样本",
                    TargetId = "recOld",
                    HitCount = -5
                },
                new ProductionAliasEntry
                {
                    Id = "winner",
                    Scope = "project",
                    ContextId = "",
                    NormalizedKey = "x1",
                    RawSample = "新样本",
                    TargetId = "recNew",
                    HitCount = 2
                },
                new ProductionAliasEntry
                {
                    Id = "",
                    Scope = "shift",
                    NormalizedKey = "两班",
                    RawSample = "两班",
                    TargetId = "双班",
                    HitCount = -1
                }
            ],
            Stopwords =
            [
                new ProductionStopwordEntry { Id = "", NormalizedKey = "  ", RawSample = "empty" },
                new ProductionStopwordEntry { Id = "sw-old", NormalizedKey = "废话", RawSample = "废话1" },
                new ProductionStopwordEntry { Id = "sw-new", NormalizedKey = "废话", RawSample = "废话2" }
            ]
        });

        Assert.Equal(1, saved.SchemaVersion);
        Assert.Equal(2, saved.Aliases.Count);
        var projAlias = Assert.Single(saved.Aliases, a => a.Scope == "project");
        Assert.Equal("winner", projAlias.Id);
        Assert.Equal("recNew", projAlias.TargetId);
        Assert.Equal("新样本", projAlias.RawSample);
        Assert.Null(projAlias.ContextId);

        var shiftAlias = Assert.Single(saved.Aliases, a => a.Scope == "shift");
        Assert.False(string.IsNullOrWhiteSpace(shiftAlias.Id));
        Assert.Equal(0, shiftAlias.HitCount);

        var sw = Assert.Single(saved.Stopwords);
        Assert.Equal("sw-new", sw.Id);
        Assert.Equal("废话2", sw.RawSample);
    }

    [Fact]
    public void Load_backs_up_corrupted_json_and_falls_back_to_empty_lexicon()
    {
        var diagnostics = new List<string>();
        var store = ProductionMessageLexiconStore.ForDirectory(_tempDir, diagnostics.Add);
        File.WriteAllText(store.FilePath, "{corrupted-json");

        var loaded = store.Load();

        Assert.Equal(1, loaded.SchemaVersion);
        Assert.Empty(loaded.Aliases);
        Assert.Empty(loaded.Stopwords);
        Assert.NotEmpty(diagnostics);
        var backups = Directory.GetFiles(_tempDir, $"{ProductionMessageLexiconStore.FileName}.corrupt-*.bak");
        Assert.Single(backups);
    }

    [Fact]
    public async Task OperationDispatcher_routes_lexicon_get_and_save_and_rejects_invalid_payloads()
    {
        var store = ProductionMessageLexiconStore.ForDirectory(_tempDir);
        var host = new CaptureBridgeHost();
        var dispatcher = new OperationDispatcher(host);

        var saveResult = dispatcher.SaveProductionLexicon(
            JsonDocument.Parse("""
                {
                  "lexicon": {
                    "schemaVersion": 1,
                    "aliases": [
                      {
                        "id": "a1",
                        "scope": "project",
                        "normalizedKey": "test",
                        "rawSample": "测试",
                        "targetId": "rec123",
                        "targetLabelSnapshot": "测试项目",
                        "hitCount": 1
                      }
                    ],
                    "stopwords": []
                  }
                }
                """).RootElement,
            store);

        var saveJson = JsonSerializer.SerializeToElement(saveResult);
        Assert.Equal(store.FilePath, saveJson.GetProperty("path").GetString());
        Assert.Equal("rec123", saveJson.GetProperty("lexicon").GetProperty("aliases")[0].GetProperty("targetId").GetString());

        var getResult = dispatcher.GetProductionLexicon(store);
        var getJson = JsonSerializer.SerializeToElement(getResult);
        Assert.Equal("test", getJson.GetProperty("lexicon").GetProperty("aliases")[0].GetProperty("normalizedKey").GetString());

        Assert.Throws<InvalidOperationException>(() =>
            dispatcher.SaveProductionLexicon(JsonDocument.Parse("{\"bad\": 123}").RootElement, store));

        await dispatcher.HandleAsync(JsonDocument.Parse("""
            { "id": "req-invalid", "operation": "production.lexicon.save", "payload": { "lexicon": "bad" } }
            """).RootElement);
        Assert.Single(host.Messages);
        var errMsg = JsonDocument.Parse(host.Messages[0]).RootElement;
        Assert.False(errMsg.GetProperty("ok").GetBoolean());
        Assert.Contains("lexicon", errMsg.GetProperty("error").GetString());
    }

    private sealed class CaptureBridgeHost : IBridgeHost
    {
        public List<string> Messages { get; } = [];
        public string? AppVersion => "test";
        public nint GetWindowHandle() => 0;
        public void Mark(string stage) { }
        public void Post(string json) => Messages.Add(json);
    }
}
