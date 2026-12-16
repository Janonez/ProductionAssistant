using System.Text.Json;
using ProductionAssistant.Services;
using Xunit;

namespace ProductionAssistant.Tests;

public sealed class GroupSubmissionConfigurationTests : IDisposable
{
    private readonly string _directory = Path.Combine(Path.GetTempPath(), "group-submission-test-" + Guid.NewGuid().ToString("N"));
    private static readonly GroupSubmissionSource Source = new("table/field", "数据表 · 指标", "table", "field");
    private static readonly GroupSubmissionSource SecondSource = new("table/field2", "数据表 · 指标2", "table", "field2");
    private static readonly GroupSubmissionDocument Document = new("fixture-document", 4);
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private string FilePath => Path.Combine(_directory, GroupSubmissionConfigurationStore.FileName);
    private GroupSubmissionConfigurationStore Store => new(FilePath, _ => { });

    [Fact]
    public void Missing_configuration_uses_defaults_and_empty_businesses_block_the_schedule()
    {
        var initial = Store.Read(Document, [Source]);
        Assert.Equal(0, initial.Revision);
        Assert.Equal("09:00", initial.Rules.Time);
        Assert.Equal("yesterday", initial.Rules.BusinessDateMode);
        Assert.Equal("ask", initial.Rules.ConflictPolicy);
        Assert.Equal(30, initial.Rules.RetryMinutes);
        Assert.Equal("14:00", initial.Rules.RetryUntil);
        Assert.Equal(30, initial.Rules.MissedRunAlertDelayMinutes);
        Assert.Empty(initial.Businesses);
        Assert.False(File.Exists(FilePath));
        var saved = Store.Save(Json(new { revision = 0, rules = initial.Rules with { Automatic = true } }), Document, [Source]);
        Assert.NotNull(saved.Configuration);
        Assert.True(saved.Configuration.Rules.Automatic);
        Assert.False(saved.Configuration.HasBusiness);
        Assert.Null(saved.Configuration.NextRunAt);
    }

    [Fact]
    public void Validates_each_rule_field_and_preserves_the_revision_on_failure()
    {
        var rules = GroupSubmissionRules.Defaults();
        var invalid = Store.Save(Json(new
        {
            revision = 0,
            rules = rules with { Time = "24:00", Weekdays = [], RetryMinutes = 0, RetryUntil = "9:00", BusinessDateMode = "tomorrow", ConflictPolicy = "overwrite", MissedRunAlertDelayMinutes = -1 }
        }), Document, [Source]);
        Assert.Null(invalid.Configuration);
        Assert.Equal(
            new[] { "rules.businessDateMode", "rules.conflictPolicy", "rules.missedRunAlertDelayMinutes", "rules.retryMinutes", "rules.retryUntil", "rules.time", "rules.weekdays" },
            invalid.FieldErrors!.Keys.Order());
        var overMaxRetry = Store.Save(Json(new { revision = 0, rules = rules with { RetryMinutes = 181 } }), Document, [Source]);
        Assert.Contains("rules.retryMinutes", overMaxRetry.FieldErrors!.Keys);
        var invalidDeadline = Store.Save(Json(new { revision = 0, rules = rules with { Weekdays = [1, 1], MissingData = "skip", RetryUntil = rules.Time } }), Document, [Source]);
        Assert.Contains("rules.retryUntil", invalidDeadline.FieldErrors!.Keys);
        Assert.Contains("rules.weekdays", invalidDeadline.FieldErrors.Keys);
        Assert.Equal(0, Store.Read(Document, [Source]).Revision);
    }

    [Fact]
    public void Backfills_legacy_rules_missing_new_fields_and_roundtrips_new_modes()
    {
        Directory.CreateDirectory(_directory);
        var legacyJson = JsonSerializer.Serialize(new
        {
            revision = 2,
            businesses = Array.Empty<object>(),
            rules = new
            {
                automatic = true,
                time = "08:30",
                weekdays = new[] { 1, 2, 3, 4, 5 },
                missingData = "skip",
                retryMinutes = 15,
                retryUntil = "18:30"
            }
        }, JsonOptions);
        File.WriteAllText(FilePath, legacyJson);

        var diagnostics = new List<string>();
        var store = new GroupSubmissionConfigurationStore(FilePath, diagnostics.Add);
        var view = store.Read(Document, [Source]);
        Assert.Empty(diagnostics);
        Assert.Empty(Directory.GetFiles(_directory, "*.bak"));
        Assert.Equal(2, view.Revision);
        Assert.Equal("yesterday", view.Rules.BusinessDateMode);
        Assert.Equal("ask", view.Rules.ConflictPolicy);
        Assert.Equal(30, view.Rules.MissedRunAlertDelayMinutes);

        var updated = store.Save(Json(new
        {
            revision = 2,
            rules = view.Rules with { BusinessDateMode = "today", ConflictPolicy = "skip", MissedRunAlertDelayMinutes = 45 }
        }), Document, [Source]);
        Assert.NotNull(updated.Configuration);
        Assert.Equal("today", updated.Configuration.Rules.BusinessDateMode);
        Assert.Equal("skip", updated.Configuration.Rules.ConflictPolicy);
        Assert.Equal(45, updated.Configuration.Rules.MissedRunAlertDelayMinutes);

        var reloaded = store.Read(Document, [Source]);
        Assert.Equal(3, reloaded.Revision);
        Assert.Equal("today", reloaded.Rules.BusinessDateMode);
        Assert.Equal("skip", reloaded.Rules.ConflictPolicy);
    }

    [Fact]
    public void Reads_group_submission_runs_from_empty_missing_and_filtered_store()
    {
        var runsPath = Path.Combine(_directory, GroupSubmissionRunsStore.FileName);
        Assert.Empty(GroupSubmissionRunsStore.Read(runsPath, "doc-1", 20));

        Directory.CreateDirectory(_directory);
        File.WriteAllText(runsPath, JsonSerializer.Serialize(new object[]
        {
            new { runId = "r1", documentId = "doc-1", startedAt = "2026-12-01T09:00:00+08:00", overallStatus = "succeeded" },
            new { runId = "r2", documentId = "doc-2", startedAt = "2026-12-03T09:00:00+08:00", overallStatus = "failed" },
            new { runId = "r3", documentId = "doc-1", startedAt = "2026-12-04T09:00:00+08:00", overallStatus = "pending_auth" },
            new { runId = "r4", documentId = "doc-1", startedAt = "2026-12-02T09:00:00+08:00", overallStatus = "partial" },
        }, JsonOptions));

        var doc1Runs = GroupSubmissionRunsStore.Read(runsPath, "doc-1", 2);
        Assert.Equal(2, doc1Runs.Length);
        Assert.Equal("r3", doc1Runs[0].GetProperty("runId").GetString());
        Assert.Equal("r4", doc1Runs[1].GetProperty("runId").GetString());

        var allRuns = GroupSubmissionRunsStore.Read(runsPath, null, 200);
        Assert.Equal(4, allRuns.Length);
    }

    [Fact]
    public void Validates_business_names_sources_identity_and_fixed_positions()
    {
        var bad = Store.Save(BusinessPayload(0, FixedBusiness("first", " ") with
        {
            Position = FixedPosition() with { Step = 0 },
            DataSource = Source with { FieldId = "unknown" }
        }), Document, [Source]);
        Assert.Equal(new[] { "business.dataSource", "business.name", "business.position" }, bad.FieldErrors!.Keys.Order());

        var legacyReject = Store.Save(BusinessPayload(0, new("first", "旧格式", Source,
            new("configured", First: new("2026-11-16", "F9"), Second: new("2026-11-17", "G9"), Direction: "right", Step: 1, Preview: []))),
            Document, [Source]);
        Assert.Contains("business.position", legacyReject.FieldErrors!.Keys);

        var fixedMissingSheet = Store.Save(BusinessPayload(0, new("first", "缺工作表", Source,
            FixedPosition() with { Sheet = " " })), Document, [Source]);
        Assert.Contains("business.position", fixedMissingSheet.FieldErrors!.Keys);

        var savedIdentity = Store.Save(BusinessPayload(0, IdentityBusiness("first", "  自定义业务 ")), Document, [Source, SecondSource]).Configuration!;
        var item = Assert.Single(savedIdentity.Businesses);
        Assert.Equal("自定义业务", item.Name);
        Assert.Equal("identity", item.Position.Mode);
        Assert.Equal("下料 · 滨海公司 · 吨", item.Position.Summary);
        Assert.True(savedIdentity.HasBusiness);

        var savedFixed = Store.Save(BusinessPayload(1, FixedBusiness("second", "固定业务") with { DataSource = SecondSource }),
            Document, [Source, SecondSource]).Configuration!;
        var fixedItem = Assert.Single(savedFixed.Businesses, b => b.Id == "second");
        Assert.Equal("fixed", fixedItem.Position.Mode);
        Assert.Equal(new[] { "H9", "I9", "J9" }, fixedItem.Position.Preview!.Select(sample => sample.Cell));

        var duplicate = Store.Save(BusinessPayload(2, IdentityBusiness("third", "自定义业务")), Document, [Source, SecondSource]);
        Assert.Contains("business.name", duplicate.FieldErrors!.Keys);
        Assert.Equal(2, Store.Read(Document, [Source, SecondSource]).Businesses.Length);
        Assert.False(Store.Read(Document, []).HasBusiness);

        var changedDocument = Store.Read(Document with { Revision = 5 }, [Source, SecondSource]);
        Assert.All(changedDocument.Businesses, b => Assert.Equal("invalid", b.Position.Status));
        Assert.False(changedDocument.HasBusiness);
        Assert.Null(changedDocument.NextRunAt);
        Assert.True(Store.Save(BusinessPayload(2, IdentityBusiness("first", "旧文档位置")), Document with { Revision = 5 }, [Source]).Conflict);

        // Editing an invalidated business's name while keeping status = invalid is allowed.
        var renamedWhileInvalid = Store.Save(Json(new
        {
            revision = 2,
            documentRevision = 5,
            business = new GroupSubmissionBusiness("first", "改名后业务", Source, new("invalid"))
        }), Document with { Revision = 5 }, [Source, SecondSource]);
        Assert.NotNull(renamedWhileInvalid.Configuration);
        Assert.Equal("invalid", Assert.Single(renamedWhileInvalid.Configuration.Businesses, b => b.Id == "first").Position.Status);
    }

    [Fact]
    public void Supports_unconfigured_businesses_batch_add_and_atomic_batch_position_updates()
    {
        var batchAdd = Store.Save(Json(new
        {
            revision = 0,
            documentRevision = Document.Revision,
            businesses = new object[]
            {
                new GroupSubmissionBusiness("b1", "下料量", Source, new("unconfigured")),
                new GroupSubmissionBusiness("b2", "焊接量", SecondSource, new("unconfigured")),
            }
        }), Document, [Source, SecondSource]);

        Assert.NotNull(batchAdd.Configuration);
        Assert.Equal(2, batchAdd.Configuration.Businesses.Length);
        Assert.All(batchAdd.Configuration.Businesses, b => Assert.Equal("unconfigured", b.Position.Status));
        Assert.False(batchAdd.Configuration.HasBusiness);

        var badBatchAdd = Store.Save(Json(new
        {
            revision = 1,
            documentRevision = Document.Revision,
            businesses = new object[]
            {
                new GroupSubmissionBusiness("b3", "合法业务", Source, new("unconfigured")),
                new GroupSubmissionBusiness("b4", "下料量", SecondSource, new("unconfigured")),
            }
        }), Document, [Source, SecondSource]);
        Assert.Null(badBatchAdd.Configuration);
        Assert.Contains("businesses[1].name", badBatchAdd.FieldErrors!.Keys);
        Assert.Equal(2, Store.Read(Document, [Source, SecondSource]).Businesses.Length);

        var badPositions = Store.Save(Json(new
        {
            revision = 1,
            documentRevision = Document.Revision,
            businessPositions = new[]
            {
                new GroupSubmissionPositionUpdate("b1", IdentityPosition()),
                new GroupSubmissionPositionUpdate("unknown", IdentityPosition()),
            }
        }), Document, [Source, SecondSource]);
        Assert.Null(badPositions.Configuration);
        Assert.Contains("businessPositions[1].id", badPositions.FieldErrors!.Keys);
        Assert.All(Store.Read(Document, [Source, SecondSource]).Businesses, b => Assert.Equal("unconfigured", b.Position.Status));

        var updated = Store.Save(Json(new
        {
            revision = 1,
            documentRevision = Document.Revision,
            businessPositions = new[]
            {
                new GroupSubmissionPositionUpdate("b1", IdentityPosition()),
                new GroupSubmissionPositionUpdate("b2", FixedPosition()),
            }
        }), Document, [Source, SecondSource]);
        Assert.NotNull(updated.Configuration);
        Assert.True(updated.Configuration.HasBusiness);
        Assert.Equal("configured", updated.Configuration.Businesses[0].Position.Status);
        Assert.Equal("identity", updated.Configuration.Businesses[0].Position.Mode);
        Assert.Equal("configured", updated.Configuration.Businesses[1].Position.Status);
        Assert.Equal("fixed", updated.Configuration.Businesses[1].Position.Mode);
    }

    [Fact]
    public void Persists_position_verification_supports_legacy_missing_verification_and_rejects_invalid_fields()
    {
        Directory.CreateDirectory(_directory);
        var legacyJson = JsonSerializer.Serialize(new
        {
            revision = 1,
            rules = GroupSubmissionRules.Defaults(),
            businesses = new object[]
            {
                new
                {
                    id = "b1",
                    name = "下料量",
                    dataSource = Source,
                    documentId = Document.Id,
                    documentRevision = Document.Revision,
                    position = new
                    {
                        status = "configured",
                        mode = "identity",
                        summary = "下料 · 滨海公司 · 吨",
                        identity = IdentityPosition().Identity,
                    }
                },
                new
                {
                    id = "b2",
                    name = "焊接量",
                    dataSource = SecondSource,
                    documentId = Document.Id,
                    documentRevision = Document.Revision,
                    position = FixedPosition(),
                }
            }
        }, JsonOptions);
        File.WriteAllText(FilePath, legacyJson);

        var diagnostics = new List<string>();
        var store = new GroupSubmissionConfigurationStore(FilePath, diagnostics.Add);
        var initial = store.Read(Document, [Source, SecondSource]);
        Assert.Empty(diagnostics);
        Assert.Empty(Directory.GetFiles(_directory, "*.bak"));
        Assert.Null(initial.Businesses[0].Position.Verification);
        Assert.Null(initial.Businesses[1].Position.Verification);

        var okVerification = new GroupSubmissionPositionVerification(
            Status: "ok",
            Sheet: "  下料、焊接（26年12月） ",
            FirstDate: "2026-12-01",
            LastDate: "2026-12-31",
            FirstAddress: " f9 ",
            LastAddress: " aj9 ",
            SpacingText: " 逐列相邻 ",
            MatchedDays: 31,
            TotalDaysInMonth: 31,
            MissingDates: [],
            CrossMonthVerified: true,
            Permission: new("writable"),
            Error: null,
            CheckedAt: "2026-12-07T05:00:00Z");

        var errorVerification = new GroupSubmissionPositionVerification(
            Status: "error",
            Sheet: "日报",
            Error: new("RowNotFound", "未找到对应行标题"),
            CheckedAt: "2026-12-07T05:00:00Z");

        var saved = store.Save(Json(new
        {
            revision = 1,
            documentRevision = Document.Revision,
            businessPositions = new[]
            {
                new GroupSubmissionPositionUpdate("b1", IdentityPosition() with { Verification = okVerification }),
                new GroupSubmissionPositionUpdate("b2", FixedPosition() with { Verification = errorVerification }),
            }
        }), Document, [Source, SecondSource]);

        Assert.NotNull(saved.Configuration);
        var reloaded = store.Read(Document, [Source, SecondSource]);
        var b1 = Assert.Single(reloaded.Businesses, b => b.Id == "b1");
        Assert.NotNull(b1.Position.Verification);
        Assert.Equal("ok", b1.Position.Verification!.Status);
        Assert.Equal("下料、焊接（26年12月）", b1.Position.Verification.Sheet);
        Assert.Equal("F9", b1.Position.Verification.FirstAddress);
        Assert.Equal("AJ9", b1.Position.Verification.LastAddress);
        Assert.Equal("逐列相邻", b1.Position.Verification.SpacingText);
        Assert.Equal(31, b1.Position.Verification.MatchedDays);
        Assert.Equal(31, b1.Position.Verification.TotalDaysInMonth);
        Assert.True(b1.Position.Verification.CrossMonthVerified);
        Assert.Equal("writable", b1.Position.Verification.Permission?.Status);
        Assert.Null(b1.Position.Verification.Error);

        var b2 = Assert.Single(reloaded.Businesses, b => b.Id == "b2");
        Assert.NotNull(b2.Position.Verification);
        Assert.Equal("error", b2.Position.Verification!.Status);
        Assert.Equal("RowNotFound", b2.Position.Verification.Error?.Code);
        Assert.Equal("未找到对应行标题", b2.Position.Verification.Error?.Message);
        Assert.Null(b2.Position.Verification.FirstAddress);

        // Editing a business keeps persisted verification cleanly.
        var edited = store.Save(Json(new
        {
            revision = 2,
            documentRevision = Document.Revision,
            business = b1 with { Name = "下料量（重命名）" }
        }), Document, [Source, SecondSource]);
        Assert.NotNull(edited.Configuration);
        Assert.Equal("writable", Assert.Single(edited.Configuration.Businesses, b => b.Id == "b1").Position.Verification?.Permission?.Status);

        // Document revision change invalidates position and drops stale verification.
        var invalidatedView = store.Read(Document with { Revision = Document.Revision + 1 }, [Source, SecondSource]);
        Assert.All(invalidatedView.Businesses, b =>
        {
            Assert.Equal("invalid", b.Position.Status);
            Assert.Null(b.Position.Verification);
        });

        // Invalid verification payloads are rejected without incrementing revision.
        var badCases = new[]
        {
            okVerification with { Status = "bogus" },
            okVerification with { Error = new("RowNotFound", "bad") },
            errorVerification with { Error = null },
            okVerification with { Permission = new("admin") },
            okVerification with { FirstDate = "2026/12/01" },
            okVerification with { FirstAddress = "99Z" },
            okVerification with { MatchedDays = -1 },
            okVerification with { MatchedDays = 31, TotalDaysInMonth = 30 },
            okVerification with { CheckedAt = "not-a-timestamp" },
        };
        foreach (var badVer in badCases)
        {
            var rejected = store.Save(Json(new
            {
                revision = 3,
                documentRevision = Document.Revision,
                businessPositions = new[]
                {
                    new GroupSubmissionPositionUpdate("b1", IdentityPosition() with { Verification = badVer }),
                }
            }), Document, [Source, SecondSource]);
            Assert.Null(rejected.Configuration);
            Assert.Contains("businessPositions[0].position", rejected.FieldErrors!.Keys);
        }
        Assert.Equal(3, store.Read(Document, [Source, SecondSource]).Revision);
    }

    [Fact]
    public void Legacy_sample_positions_on_disk_are_marked_invalid_without_failing_validation()
    {
        Directory.CreateDirectory(_directory);
        var legacyJson = JsonSerializer.Serialize(new
        {
            revision = 3,
            rules = GroupSubmissionRules.Defaults(),
            businesses = new object[]
            {
                new
                {
                    id = "legacy-1",
                    name = "旧示例业务",
                    dataSource = Source,
                    documentId = Document.Id,
                    documentRevision = Document.Revision,
                    position = new
                    {
                        status = "configured",
                        first = new { date = "2026-11-16", cell = "F9" },
                        second = new { date = "2026-11-17", cell = "G9" },
                        direction = "right",
                        step = 1,
                        preview = new[] { new { date = "2026-11-18", cell = "H9" } },
                    }
                }
            }
        }, JsonOptions);
        File.WriteAllText(FilePath, legacyJson);

        var diagnostics = new List<string>();
        var store = new GroupSubmissionConfigurationStore(FilePath, diagnostics.Add);
        var view = store.Read(Document, [Source]);
        Assert.Empty(diagnostics);
        Assert.Equal(3, view.Revision);
        Assert.False(view.HasBusiness);
        var item = Assert.Single(view.Businesses);
        Assert.Equal("旧示例业务", item.Name);
        Assert.Equal("invalid", item.Position.Status);
    }

    [Fact]
    public async Task Only_one_writer_can_save_a_revision()
    {
        var writes = new[] { "07:00", "08:00" }.Select(time => Task.Run(() => Store.Save(Json(new
        {
            revision = 0, rules = GroupSubmissionRules.Defaults() with { Time = time }
        }), Document, [Source])));
        var results = await Task.WhenAll(writes);
        var winner = Assert.Single(results, result => result.Configuration is not null).Configuration!;
        var rejected = Assert.Single(results, result => result.Conflict);
        Assert.Contains("刷新", rejected.Error);
        Assert.Equal(1, winner.Revision);
        Assert.Equal(winner.Rules.Time, Store.Read(Document, [Source]).Rules.Time);
    }

    [Theory]
    [InlineData("{")]
    [InlineData("null")]
    [InlineData("{\"revision\":2,\"businesses\":[],\"rules\":null}")]
    public void Corruption_is_preserved_and_reported_before_falling_back(string damaged)
    {
        Directory.CreateDirectory(_directory);
        File.WriteAllText(FilePath, damaged);
        var diagnostics = new List<string>();
        var store = new GroupSubmissionConfigurationStore(FilePath, diagnostics.Add);
        Assert.Equal(0, store.Read(Document, [Source]).Revision);
        Assert.Contains("配置损坏", Assert.Single(diagnostics));
        Assert.Equal(damaged, File.ReadAllText(Assert.Single(Directory.GetFiles(_directory, "*.bak"))));
        Assert.False(File.Exists(FilePath));
        Assert.NotNull(store.Save(Json(new { revision = 0, rules = GroupSubmissionRules.Defaults() }), Document, [Source]).Configuration);
    }

    [Fact]
    public void Atomic_store_keeps_last_good_file_if_writing_temporary_file_fails()
    {
        var store = new AtomicJsonStore<object>(FilePath, () => new { sequence = 0 }, _ => true, _ => { });
        Assert.True(store.Update<bool>(_ => (new { sequence = 1 }, true)));
        var previous = File.ReadAllBytes(FilePath);
        Assert.Throws<NotSupportedException>(() => store.Update<bool>(_ => (new { unsupported = (Action)(() => { }) }, true)));
        Assert.Equal(previous, File.ReadAllBytes(FilePath));
        Assert.Empty(Directory.GetFiles(_directory, "*.tmp"));
        Assert.True(store.Update<bool>(_ => (new { sequence = 2 }, true)));
        Assert.Equal(2, Assert.IsType<JsonElement>(store.Read()).GetProperty("sequence").GetInt32());
        Assert.Empty(Directory.GetFiles(_directory, "*.tmp"));
    }

    [Fact]
    public void Next_run_uses_local_weekdays_and_skips_missed_or_disabled_occurrences()
    {
        var zone = TimeZoneInfo.CreateCustomTimeZone("fixture+8", TimeSpan.FromHours(8), "fixture", "fixture");
        var monday = new DateTimeOffset(2026, 11, 16, 8, 59, 0, TimeSpan.FromHours(8));
        var rules = GroupSubmissionRules.Defaults() with { Automatic = true, Weekdays = [1, 3] };
        var expected = monday.AddMinutes(1);
        Assert.Equal(expected, TencentSheetTaskScheduler.NextGroupSubmissionRun(rules, true, monday.ToUniversalTime(), zone));
        Assert.Equal(expected.AddDays(2), TencentSheetTaskScheduler.NextGroupSubmissionRun(rules, true, expected, zone));
        Assert.Equal(expected.AddDays(7), TencentSheetTaskScheduler.NextGroupSubmissionRun(rules, true, expected.AddDays(2).AddMinutes(1), zone));
        Assert.Null(TencentSheetTaskScheduler.NextGroupSubmissionRun(rules, false, monday, zone));
        Assert.Null(TencentSheetTaskScheduler.NextGroupSubmissionRun(rules with { Automatic = false }, true, monday, zone));
    }

    [Fact]
    public void Computes_readiness_across_all_states_without_persisting_readiness_to_disk()
    {
        var unconfiguredCatalog = new GroupSubmissionCatalogContext([], CatalogStatus: "unconfigured");
        var unconfiguredView = Store.Read(null, unconfiguredCatalog);
        Assert.Equal(0, unconfiguredView.Readiness.TotalBusinesses);
        Assert.Equal(0, unconfiguredView.Readiness.RunnableBusinesses);
        Assert.Equal(0, unconfiguredView.Readiness.NeedsRebindCount);
        Assert.Equal(0, unconfiguredView.Readiness.NeedsPositionCount);
        Assert.Equal(0, unconfiguredView.Readiness.VerificationErrorCount);
        Assert.Equal(
            new[] { "DocumentUnconfigured", "CatalogUnavailable", "NoBusinesses" },
            unconfiguredView.Readiness.Issues.Select(i => i.Code));
        Assert.Equal(
            new[] { "connection", "catalog", "business" },
            unconfiguredView.Readiness.Issues.Select(i => i.Scope));
        Assert.All(unconfiguredView.Readiness.Issues, i => Assert.Null(i.BusinessId));

        var okVerification = new GroupSubmissionPositionVerification(
            Status: "ok",
            Sheet: "下料、焊接（26年12月）",
            FirstDate: "2026-12-01",
            LastDate: "2026-12-31",
            FirstAddress: "F9",
            LastAddress: "AJ9",
            SpacingText: "逐列相邻",
            MatchedDays: 31,
            TotalDaysInMonth: 31,
            MissingDates: [],
            CrossMonthVerified: true,
            Permission: new("writable"),
            Error: null,
            CheckedAt: "2026-12-07T05:00:00Z");

        var errorVerification = new GroupSubmissionPositionVerification(
            Status: "error",
            Sheet: "日报",
            Error: new("RowNotFound", "表中找不到对应业务行"),
            CheckedAt: "2026-12-07T05:00:00Z");

        var missingSource = new GroupSubmissionSource("table/missing", "数据表 · 已删指标", "table", "missing");
        var readyCatalog = new GroupSubmissionCatalogContext([Source, SecondSource, missingSource], CatalogStatus: "ready");

        var saved = Store.Save(Json(new
        {
            revision = 0,
            documentRevision = Document.Revision,
            businesses = new object[]
            {
                new GroupSubmissionBusiness("b-ok", "已核对业务", Source, IdentityPosition() with { Verification = okVerification }),
                new GroupSubmissionBusiness("b-legacy", "未核对历史业务", SecondSource, FixedPosition()),
                new GroupSubmissionBusiness("b-unconf", "待录制业务", Source, new("unconfigured")),
                new GroupSubmissionBusiness("b-ver-err", "核对异常业务", SecondSource, IdentityPosition() with { Verification = errorVerification }),
                new GroupSubmissionBusiness("b-rebind", "待重绑业务", missingSource, IdentityPosition() with { Verification = okVerification }),
            }
        }), Document, readyCatalog);

        Assert.NotNull(saved.Configuration);
        var mixedCatalog = new GroupSubmissionCatalogContext([Source, SecondSource], CatalogStatus: "ready");
        var mixedView = Store.Read(Document, mixedCatalog);
        Assert.Equal(5, mixedView.Readiness.TotalBusinesses);
        Assert.Equal(2, mixedView.Readiness.RunnableBusinesses);
        Assert.Equal(1, mixedView.Readiness.NeedsRebindCount);
        Assert.Equal(1, mixedView.Readiness.NeedsPositionCount);
        Assert.Equal(1, mixedView.Readiness.VerificationErrorCount);
        Assert.True(mixedView.HasBusiness);

        var issuesByCode = mixedView.Readiness.Issues.ToDictionary(i => (i.Code, i.BusinessId));
        Assert.Equal(3, issuesByCode.Count);
        Assert.Equal("position", issuesByCode[("PositionUnconfigured", "b-unconf")].Scope);
        Assert.Equal("position", issuesByCode[("PositionVerificationError", "b-ver-err")].Scope);
        Assert.Contains("表中找不到对应业务行", issuesByCode[("PositionVerificationError", "b-ver-err")].Message);
        Assert.Equal("business", issuesByCode[("DataSourceNeedsRebind", "b-rebind")].Scope);

        // Catalog error surfaces CatalogUnavailable and prevents runnable count without fabricating needsRebind.
        var erroredCatalog = new GroupSubmissionCatalogContext([], CatalogStatus: "error", CatalogError: "Teable 鉴权失败");
        var erroredView = Store.Read(Document, erroredCatalog);
        Assert.Equal(5, erroredView.Readiness.TotalBusinesses);
        Assert.Equal(0, erroredView.Readiness.RunnableBusinesses);
        Assert.Equal(0, erroredView.Readiness.NeedsRebindCount);
        Assert.Equal(1, erroredView.Readiness.NeedsPositionCount);
        Assert.Equal(1, erroredView.Readiness.VerificationErrorCount);
        var catalogIssue = Assert.Single(erroredView.Readiness.Issues, i => i.Code == "CatalogUnavailable");
        Assert.Equal("catalog", catalogIssue.Scope);
        Assert.Equal("Teable 鉴权失败", catalogIssue.Message);

        // Document revision bump marks configured positions invalid and clears verification errors.
        var invalidatedView = Store.Read(Document with { Revision = Document.Revision + 1 }, mixedCatalog);
        Assert.Equal(5, invalidatedView.Readiness.TotalBusinesses);
        Assert.Equal(0, invalidatedView.Readiness.RunnableBusinesses);
        Assert.Equal(1, invalidatedView.Readiness.NeedsRebindCount);
        Assert.Equal(5, invalidatedView.Readiness.NeedsPositionCount);
        Assert.Equal(0, invalidatedView.Readiness.VerificationErrorCount);
        Assert.Contains(invalidatedView.Readiness.Issues, i => i.Code == "PositionUnconfigured" && i.BusinessId == "b-unconf");
        Assert.Equal(4, invalidatedView.Readiness.Issues.Count(i => i.Code == "PositionInvalid"));
        Assert.Contains(invalidatedView.Readiness.Issues, i => i.Code == "DataSourceNeedsRebind" && i.BusinessId == "b-rebind");
        Assert.Contains(invalidatedView.Readiness.Issues, i => i.Code == "PositionInvalid" && i.BusinessId == "b-rebind");

        // All-ready state returns zero problem counts and empty issues on both Save and Read.
        var fixAll = Store.Save(Json(new
        {
            revision = 1,
            documentRevision = Document.Revision,
            deleteBusinessIds = new[] { "b-unconf", "b-ver-err", "b-rebind" }
        }), Document, mixedCatalog);
        Assert.NotNull(fixAll.Configuration);
        Assert.Equal(2, fixAll.Configuration.Readiness.TotalBusinesses);
        Assert.Equal(2, fixAll.Configuration.Readiness.RunnableBusinesses);
        Assert.Equal(0, fixAll.Configuration.Readiness.NeedsRebindCount);
        Assert.Equal(0, fixAll.Configuration.Readiness.NeedsPositionCount);
        Assert.Equal(0, fixAll.Configuration.Readiness.VerificationErrorCount);
        Assert.Empty(fixAll.Configuration.Readiness.Issues);

        var reloadedReady = Store.Read(Document, mixedCatalog);
        Assert.Equal(2, reloadedReady.Readiness.RunnableBusinesses);
        Assert.Empty(reloadedReady.Readiness.Issues);

        // Readiness must remain computed at runtime and never be persisted to disk JSON.
        using var diskJson = JsonDocument.Parse(File.ReadAllText(FilePath));
        Assert.False(diskJson.RootElement.TryGetProperty("readiness", out _));
    }

    private static JsonElement Json<T>(T value) => JsonSerializer.SerializeToElement(value, JsonOptions);
    private static JsonElement BusinessPayload(int revision, GroupSubmissionBusiness business) => Json(new { revision, documentRevision = Document.Revision, business });

    private static GroupSubmissionPosition IdentityPosition() => new(
        Status: "configured",
        Mode: "identity",
        Identity: new(
            Version: 1,
            Sheet: new("下料、焊接（{yy}年{M}月）", "下料、焊接（26年12月）"),
            Axis: "columns",
            Date: new("{yyyy}年{M}月{d}日", 1, 0),
            CrossLabels: [],
            PathLabels: ["下料", "滨海公司", "吨"],
            Evidence: new("2026-12-01", "F9", "下料、焊接（26年12月）")));

    private static GroupSubmissionPosition FixedPosition() => new(
        Status: "configured",
        Mode: "fixed",
        Sheet: "日报",
        First: new("2026-11-16", "F9"),
        Second: new("2026-11-17", "G9"),
        Direction: "right",
        Step: 1,
        Preview: []);

    private static GroupSubmissionBusiness IdentityBusiness(string id, string name) => new(id, name, Source, IdentityPosition());
    private static GroupSubmissionBusiness FixedBusiness(string id, string name) => new(id, name, Source, FixedPosition());

    public void Dispose() { if (Directory.Exists(_directory)) Directory.Delete(_directory, recursive: true); }
}
