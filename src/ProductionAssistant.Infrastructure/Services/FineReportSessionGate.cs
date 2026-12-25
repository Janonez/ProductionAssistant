namespace ProductionAssistant.Services;

/// <summary>
/// 进程级 FineReport 会话互斥门，串行化机加工统计（report.run / report.authenticate）
/// 与生产消息内网同步（intranet.syncRow），避免多 Playwright 进程并发读写 finereport-state.json。
/// </summary>
public sealed class FineReportSessionGate
{
    public static FineReportSessionGate Shared { get; } = new();

    private readonly SemaphoreSlim _semaphore = new(1, 1);

    public async Task<IDisposable> AcquireAsync(CancellationToken cancellationToken = default)
    {
        await _semaphore.WaitAsync(cancellationToken);
        return new GateLease(_semaphore);
    }

    public async Task<T> ExecuteAsync<T>(
        Func<CancellationToken, Task<T>> action,
        CancellationToken cancellationToken = default)
    {
        using var _ = await AcquireAsync(cancellationToken);
        return await action(cancellationToken);
    }

    private sealed class GateLease(SemaphoreSlim semaphore) : IDisposable
    {
        private int _released;

        public void Dispose()
        {
            if (Interlocked.Exchange(ref _released, 1) == 0)
            {
                semaphore.Release();
            }
        }
    }
}
