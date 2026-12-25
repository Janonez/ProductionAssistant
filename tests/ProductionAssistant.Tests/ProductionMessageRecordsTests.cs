using System.Text.Json.Nodes;
using ProductionAssistant.Data;
using ProductionAssistant.Services;
using Xunit;

namespace ProductionAssistant.Tests;

public sealed class ProductionMessageRecordsTests
{
    private static readonly DataConnectionProfile TestProfile = new(
        "teable-main",
        "Teable",
        "teable",
        "https://teable.example.com",
        "tbl_secret_token_123");

    private static JsonArray BuildCuttingFields() =>
        new(
            new JsonObject { ["id"] = "fldBiz", ["name"] = "业务", ["type"] = "singleLineText" },
            new JsonObject { ["id"] = "fldDate", ["name"] = "日期", ["type"] = "date" },
            new JsonObject { ["id"] = "fldCount", ["name"] = "数量（张）", ["type"] = "number" },
            new JsonObject { ["id"] = "fldWeight", ["name"] = "下料（吨）", ["type"] = "number" },
            new JsonObject
            {
                ["id"] = "fldProj",
                ["name"] = "项目",
                ["type"] = "link",
                ["options"] = new JsonObject
                {
                    ["relationship"] = "manyOne",
                    ["foreignTableId"] = "tblProj1"
                }
            },
            new JsonObject { ["id"] = "fldShift", ["name"] = "排班", ["type"] = "singleSelect" },
            new JsonObject { ["id"] = "fldRaw", ["name"] = "原始消息", ["type"] = "longText" },
            new JsonObject { ["id"] = "fldSyncStatus", ["name"] = "同步状态", ["type"] = "singleSelect" },
            new JsonObject { ["id"] = "fldSyncNote", ["name"] = "同步说明", ["type"] = "singleLineText" }
        );

    private static JsonArray BuildProjectFields() =>
        new(
            new JsonObject { ["id"] = "fldProjName", ["name"] = "项目", ["type"] = "formula", ["isPrimary"] = true }
        );

    [Fact]
    public async Task ListAsync_sorts_by_createdTime_desc_normalizes_utc8_dates_and_expands_project_titles()
    {
        var gateway = new FakeGateway(tableId => tableId == "tblProj1" ? BuildProjectFields() : BuildCuttingFields());
        gateway.RecordsByTable["tblCut1"] =
        [
            new JsonObject
            {
                ["id"] = "recOld",
                ["createdTime"] = "2026-12-20T08:00:00.000Z",
                ["fields"] = new JsonObject
                {
                    ["fldBiz"] = "下料",
                    ["fldDate"] = "2026-12-19T16:00:00.000Z",
                    ["fldCount"] = 10,
                    ["fldWeight"] = 5.5,
                    ["fldProj"] = new JsonObject { ["id"] = "recP1", ["title"] = "70126001 - 旧项目" },
                    ["fldShift"] = "单班"
                }
            },
            new JsonObject
            {
                ["id"] = "recNew",
                ["createdTime"] = "2026-12-24T09:15:30.000Z",
                ["fields"] = new JsonObject
                {
                    ["fldBiz"] = "2026-12-24 下料",
                    ["fldDate"] = "2026-12-23T16:00:00.000Z",
                    ["fldCount"] = 25,
                    ["fldWeight"] = 12.3456,
                    ["fldProj"] = new JsonObject { ["id"] = "recP2" },
                    ["fldShift"] = "双班",
                    ["fldRaw"] = "12.24下料今日双班，计划切割汕尾门座项目钢板25张12.35吨",
                    ["fldSyncStatus"] = "已同步",
                    ["fldSyncNote"] = "已同步至内网日报"
                }
            },
            new JsonObject
            {
                ["id"] = "recEmptyPrimary",
                ["createdTime"] = "2026-12-19T08:00:00.000Z",
                ["fields"] = new JsonObject
                {
                    ["fldDate"] = "2026-12-18T16:00:00.000Z",
                    ["fldCount"] = 5,
                    ["fldWeight"] = 2.0,
                    ["fldProj"] = new JsonObject { ["id"] = "recP1", ["title"] = "70126001 - 旧项目" },
                    ["fldShift"] = "无"
                }
            }
        ];
        gateway.RecordsByTable["tblProj1"] =
        [
            new JsonObject
            {
                ["id"] = "recP2",
                ["fields"] = new JsonObject { ["fldProjName"] = "70126002 - 汕尾新港门座项目" }
            }
        ];

        var service = new ProductionCuttingRecordsService(_ => gateway);
        var result = await service.ListAsync(TestProfile, "tblCut1");

        Assert.Equal(3, result.Records.Count);
        var first = result.Records[0];
        Assert.Equal("recNew", first.RecordId);
        Assert.Equal("2026-12-24 下料", first.PrimaryTitle);
        Assert.Equal("2026-12-24", first.Date);
        Assert.Equal("下料", first.Biz);
        Assert.Equal("双班", first.Shift);
        Assert.Equal("70126002 - 汕尾新港门座项目", first.Proj);
        Assert.Equal(25, first.N);
        Assert.Equal(12.346, first.W);
        Assert.Equal("已同步", first.SyncStatus);
        Assert.Equal("已同步至内网日报", first.SyncNote);

        var second = result.Records[1];
        Assert.Equal("recOld", second.RecordId);
        Assert.Equal("下料", second.PrimaryTitle);
        Assert.Equal("2026-12-20", second.Date);
        Assert.Null(second.RawMessage);
        Assert.Null(second.SyncStatus);
        Assert.Null(second.SyncNote);

        var third = result.Records[2];
        Assert.Equal("recEmptyPrimary", third.RecordId);
        Assert.Equal("2026-12-19", third.Date);
        Assert.Equal("2026-12-19", third.PrimaryTitle);
        Assert.Equal("下料", third.Biz);
    }

    [Fact]
    public async Task ListAsync_paginates_all_pages_before_sorting_and_applying_limit()
    {
        var gateway = new FakeGateway(_ => BuildCuttingFields());
        var rows = new List<JsonObject>(205);
        for (var i = 1; i <= 205; i++)
        {
            rows.Add(new JsonObject
            {
                ["id"] = $"rec{i:D4}",
                ["createdTime"] = $"2026-12-01T00:{i / 60:D2}:{i % 60:D2}.000Z",
                ["fields"] = new JsonObject
                {
                    ["fldBiz"] = "下料",
                    ["fldDate"] = "2026-12-01",
                    ["fldCount"] = i,
                    ["fldWeight"] = 1.0,
                    ["fldProj"] = new JsonObject { ["id"] = "recP1", ["title"] = $"项目{i}" },
                    ["fldShift"] = "双班"
                }
            });
        }
        gateway.RecordsByTable["tblCut1"] = rows;

        var service = new ProductionCuttingRecordsService(_ => gateway);
        var result = await service.ListAsync(TestProfile, "tblCut1", limit: 3);

        Assert.Equal(2, gateway.ReadPagesCalled);
        Assert.Equal(3, result.Records.Count);
        Assert.Equal("rec0205", result.Records[0].RecordId);
        Assert.Equal("rec0204", result.Records[1].RecordId);
        Assert.Equal("rec0203", result.Records[2].RecordId);
    }

    [Fact]
    public async Task ListAsync_sorts_by_lastModifiedTime_desc_with_createdTime_fallback_and_filters_blank_placeholders()
    {
        var gateway = new FakeGateway(_ => BuildCuttingFields());
        gateway.RecordsByTable["tblCut1"] =
        [
            new JsonObject
            {
                ["id"] = "recBlankPlaceholder",
                ["createdTime"] = "2026-12-31T12:00:00.000Z",
                ["lastModifiedTime"] = "2026-12-31T12:00:00.000Z",
                ["fields"] = new JsonObject
                {
                    ["fldBiz"] = "2026-12-31 下料",
                    ["fldDate"] = "2026-12-31T00:00:00+08:00",
                    ["fldCount"] = 0,
                    ["fldWeight"] = 0
                }
            },
            new JsonObject
            {
                ["id"] = "rec24",
                ["createdTime"] = "2026-12-24T08:00:00.000Z",
                ["lastModifiedTime"] = "2026-12-24T08:00:00.000Z",
                ["fields"] = new JsonObject
                {
                    ["fldBiz"] = "2026-12-24 下料",
                    ["fldDate"] = "2026-12-24T00:00:00+08:00",
                    ["fldCount"] = 1,
                    ["fldWeight"] = 1.0,
                    ["fldProj"] = new JsonObject { ["id"] = "recP1", ["title"] = "项目" },
                    ["fldShift"] = "双班",
                    ["fldSyncStatus"] = "未同步"
                }
            },
            new JsonObject
            {
                ["id"] = "rec28",
                ["createdTime"] = "2026-12-25T09:00:00.000Z",
                ["fields"] = new JsonObject
                {
                    ["fldBiz"] = "2026-12-28 下料",
                    ["fldDate"] = "2026-12-28T00:00:00+08:00",
                    ["fldCount"] = 1,
                    ["fldWeight"] = 1.0,
                    ["fldProj"] = new JsonObject { ["id"] = "recP1", ["title"] = "项目" },
                    ["fldShift"] = "双班"
                }
            },
            new JsonObject
            {
                ["id"] = "rec25",
                ["createdTime"] = "2026-12-25T07:00:00.000Z",
                ["lastModifiedTime"] = "2026-12-25T11:00:00.000Z",
                ["fields"] = new JsonObject
                {
                    ["fldBiz"] = "2026-12-25 下料",
                    ["fldDate"] = "2026-12-25T00:00:00+08:00",
                    ["fldCount"] = 1,
                    ["fldWeight"] = 1.0,
                    ["fldProj"] = new JsonObject { ["id"] = "recP1", ["title"] = "项目" },
                    ["fldShift"] = "双班"
                }
            }
        ];

        var service = new ProductionCuttingRecordsService(_ => gateway);
        var before = await service.ListAsync(TestProfile, "tblCut1");
        Assert.Equal(["rec25", "rec28", "rec24"], before.Records.Select(r => r.RecordId).ToArray());

        // Simulate sync PATCH updating status & note on rec24; newer lastModifiedTime moves rec24 to top
        gateway.RecordsByTable["tblCut1"][1]["lastModifiedTime"] = "2026-12-25T12:30:00.000Z";
        gateway.RecordsByTable["tblCut1"][1]["fields"]!["fldSyncStatus"] = "已同步";
        gateway.RecordsByTable["tblCut1"][1]["fields"]!["fldSyncNote"] = "已同步至内网日报";
        var after = await service.ListAsync(TestProfile, "tblCut1");
        Assert.Equal(["rec24", "rec25", "rec28"], after.Records.Select(r => r.RecordId).ToArray());
    }

    [Fact]
    public async Task ListAsync_fails_fast_when_unbound_or_request_fails()
    {
        var gateway = new FakeGateway(_ => throw new HttpRequestException("Teable HTTP 500"));
        var service = new ProductionCuttingRecordsService(_ => gateway);

        await Assert.ThrowsAsync<InvalidOperationException>(() => service.ListAsync(TestProfile, ""));
        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() => service.ListAsync(TestProfile, "tblCut1"));
        Assert.Contains("读取下料记录失败", ex.Message);
        Assert.DoesNotContain(TestProfile.Secret, ex.Message);
    }

    private sealed class FakeGateway(Func<string, JsonArray> fieldsFactory) : IProductionCuttingTeableGateway
    {
        public Dictionary<string, List<JsonObject>> RecordsByTable { get; } = new(StringComparer.Ordinal);
        public int ReadPagesCalled { get; private set; }

        public Task<JsonArray> ReadFieldsAsync(string tableId, CancellationToken cancellationToken = default) =>
            Task.FromResult(fieldsFactory(tableId));

        public Task<JsonObject> ReadFilteredRecordsAsync(
            string tableId,
            IReadOnlyList<string> fieldIds,
            int take,
            int skip,
            CancellationToken cancellationToken = default)
        {
            if (tableId == "tblCut1") ReadPagesCalled++;
            var list = RecordsByTable.TryGetValue(tableId, out var rows) ? rows : [];
            var slice = list.Skip(skip).Take(take).Select(item => item.DeepClone()).ToArray();
            return Task.FromResult(new JsonObject
            {
                ["records"] = new JsonArray(slice)
            });
        }

        public Task<JsonObject> CreateRecordAsync(string tableId, JsonObject fields, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();

        public Task<JsonObject> ReadRecordAsync(string tableId, string recordId, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();

        public Task<JsonObject> UpdateRecordAsync(string tableId, string recordId, JsonObject fields, CancellationToken cancellationToken = default) =>
            throw new NotSupportedException();

        public void Dispose() { }
    }
}
