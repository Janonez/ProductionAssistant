const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {
  normalizeCellValue,
  getReportViewParams,
  unwrapFineReportReceipt,
  parseFineReportInfo,
  extractReportXmlCoords,
  isBusinessReportViewRequest,
  isNoiseUiTip,
  filterUiTips,
  shouldWriteDiagLog,
  isSessionExpiredSignal,
  extractSessionId,
  escapeRegExp,
  buildDateWidgetInputSelector,
  evaluateTemplateAnchorResult,
  evaluateWriteAuthOutcome,
  ensureActiveWriteFrame,
  extractCookiesFromStorageState,
  syncCookiesToPersistentContext,
  resolveWriteBrowserCacheDir,
  shouldAbortWriteResourceRequest,
  sanitizeDirectReportUrl,
  buildDirectUrlCacheKey,
  readDirectUrlCache,
  writeDirectUrlCache,
  clearDirectUrlCache,
  planCellWrites,
  classifyBatchWriteResults,
  createWriteTimingsTracker,
  parseWorkerCommandLine,
  formatWorkerMessage,
} = require('../../src/ProductionAssistant.Assets/ReportCenter/finereport-runner.cjs')

// 1. Real-device array receipts
assert.deepEqual(
  parseFineReportInfo('[{"fr_verifyinfo":{"success":true,"info":"Verify Successfully!"}}]', 'fr_verifyinfo'),
  { success: true, message: 'Verify Successfully!' },
)
assert.deepEqual(
  parseFineReportInfo('[{"fr_submitinfo":{"success":true}}]', 'fr_submitinfo'),
  { success: true, message: '' },
)

// 2. Failure array receipt, object receipt, double-encoded JSON, invalid/empty input
assert.deepEqual(
  parseFineReportInfo('[{"fr_submitinfo":{"success":false,"message":"日期不能为空"}}]', 'fr_submitinfo'),
  { success: false, message: '日期不能为空' },
)
assert.deepEqual(
  parseFineReportInfo({ fr_verifyinfo: { success: 'false', info: '校验失败' } }, 'fr_verifyinfo'),
  { success: false, message: '校验失败' },
)
assert.deepEqual(
  parseFineReportInfo(JSON.stringify('[{"fr_submitinfo":{"success":"true","msg":"ok"}}]'), 'fr_submitinfo'),
  { success: true, message: 'ok' },
)
assert.deepEqual(parseFineReportInfo('', 'fr_submitinfo'), { success: null, message: '' })
assert.deepEqual(parseFineReportInfo(null, 'fr_submitinfo'), { success: null, message: '' })
assert.deepEqual(parseFineReportInfo('<html>502 Bad Gateway</html>', 'fr_submitinfo'), {
  success: null,
  message: '<html>502 Bad Gateway</html>',
})
assert.deepEqual(
  unwrapFineReportReceipt('[{"other":1},{"fr_submitinfo":{"success":true}}]', 'fr_submitinfo'),
  { parsed: true, payload: { success: true } },
)

// 3. normalizeCellValue
assert.equal(normalizeCellValue(' 12.4 ', 'integer'), '12')
assert.equal(normalizeCellValue(12.6, 'integer'), '13')
assert.equal(normalizeCellValue(' 12.345 ', 'number:2'), '12.35')
assert.equal(normalizeCellValue(0, 'number:2'), '0.00')
assert.equal(normalizeCellValue('', 'number:2'), '')
assert.equal(normalizeCellValue('abc', 'integer'), 'abc')
assert.equal(normalizeCellValue(' 甲班 ', 'text'), '甲班')

// 4. extractReportXmlCoords
const encodedBody = new URLSearchParams({
  op: 'fr_write',
  cmd: 'submit_w_report',
  reportXML: '<Report><C c="11" r="0">甲</C><C c="4" r="6">W1</C><C c="4" r="6">W1</C></Report>',
}).toString()
assert.deepEqual(extractReportXmlCoords(encodedBody), ['(11,0)', '(4,6)'])
assert.deepEqual(extractReportXmlCoords('<C c="5" r="6">C1</C><C c="6" r="6">10</C>'), ['(5,6)', '(6,6)'])
assert.deepEqual(extractReportXmlCoords(''), [])

// 5. getReportViewParams
assert.equal(getReportViewParams('https://fr.tz.com.cn/webroot/decision/login'), null)
const mergedParams = getReportViewParams({
  url: () => 'https://fr.tz.com.cn/webroot/decision/view/report?op=fr_write&sessionID=123',
  postData: () => 'cmd=submit_w_report&op=ignored',
})
assert.equal(mergedParams.get('op'), 'fr_write')
assert.equal(mergedParams.get('cmd'), 'submit_w_report')
assert.equal(mergedParams.get('sessionID'), '123')

// 6. isBusinessReportViewRequest
const bizCmds = ['parameters_d', 'read_w_content', 'getEditorConfig', 'write_verify', 'submit_w_report', 'clearstash']
for (const cmd of bizCmds) {
  const p = getReportViewParams(`https://fr.tz.com.cn/webroot/decision/view/report?op=fr_write&cmd=${cmd}`)
  assert.equal(isBusinessReportViewRequest(p, `https://fr.tz.com.cn/webroot/decision/view/report?op=fr_write&cmd=${cmd}`), true)
}
const noiseUrls = [
  'https://fr.tz.com.cn/webroot/decision/view/report?op=emb&resource=/com/fr/web/core/js/jquery.js',
  'https://fr.tz.com.cn/webroot/decision/view/report?op=resource&resource=/a.css',
  'https://fr.tz.com.cn/webroot/decision/view/report?op=toolbar_icon&id=1',
  'https://fr.tz.com.cn/webroot/decision/view/report/static/logo.png?op=fr_write&cmd=x',
]
for (const url of noiseUrls) {
  const p = getReportViewParams(url)
  assert.equal(isBusinessReportViewRequest(p, url), false)
}

// 7. isNoiseUiTip & filterUiTips
assert.equal(isNoiseUiTip('处理中....正在加载'), true)
assert.equal(isNoiseUiTip('  正在加载... '), true)
assert.equal(isNoiseUiTip('提交成功'), false)
assert.deepEqual(
  filterUiTips(['处理中....正在加载', '正在加载', '提交失败：日期锁定', '提交失败：日期锁定', '']),
  ['提交失败：日期锁定'],
)

// 8. shouldWriteDiagLog
const prevEnv = process.env.PA_FINEREPORT_WRITE_DIAG
try {
  delete process.env.PA_FINEREPORT_WRITE_DIAG
  assert.equal(shouldWriteDiagLog({ authStatePath: 'C:\\Users\\x\\AppData\\Local\\ProductionAssistant-Development\\auth.json' }), true)
  assert.equal(shouldWriteDiagLog({ authStatePath: 'C:\\Users\\x\\AppData\\Local\\ProductionAssistant\\auth.json' }), false)
  process.env.PA_FINEREPORT_WRITE_DIAG = '1'
  assert.equal(shouldWriteDiagLog({ authStatePath: 'C:\\Users\\x\\AppData\\Local\\ProductionAssistant\\auth.json' }), true)
  process.env.PA_FINEREPORT_WRITE_DIAG = '0'
  assert.equal(shouldWriteDiagLog({ authStatePath: 'C:\\Users\\x\\AppData\\Local\\ProductionAssistant-Development\\auth.json' }), false)
} finally {
  if (prevEnv === undefined) {
    delete process.env.PA_FINEREPORT_WRITE_DIAG
  } else {
    process.env.PA_FINEREPORT_WRITE_DIAG = prevEnv
  }
}

// 9. Sanitized real-device finereport-write-diag.jsonl samples (WorkBook 6.5 XML, js_log filter, session signals)
const realWriteVerifyXml = '<?xml version="1.0" encoding="UTF-8" ?><WorkBook><Version>6.5</Version><Report class="com.fr.report.WorkSheet" name="0"><CellElementList><C c="5" r="6"><O t="S"><![CDATA[测试客户]]></O></C><C c="6" r="6"><O t="I"><![CDATA[9]]></O></C><C c="7" r="6"><O t="I"><![CDATA[99]]></O></C></CellElementList></Report></WorkBook>'
const realWriteVerifyPost = new URLSearchParams({
  op: 'fr_write',
  cmd: 'write_verify',
  reportXML: realWriteVerifyXml,
}).toString()
assert.deepEqual(extractReportXmlCoords(realWriteVerifyPost), ['(5,6)', '(6,6)', '(7,6)'])

const jsLogUrl = 'https://fr.tz.com.cn:8443/webroot/decision/view/report?op=js_log&cmd=log_js_error'
assert.equal(isBusinessReportViewRequest(getReportViewParams(jsLogUrl), jsLogUrl), false)

assert.equal(normalizeCellValue(' 1,234.5 ', 'number:2'), '1234.50')
assert.equal(normalizeCellValue(' 1,234 ', 'integer'), '1234')
assert.equal(normalizeCellValue('第一行\r\n第二行\r第三行', 'text'), '第一行\n第二行\n第三行')
assert.equal(normalizeCellValue({ value: 42 }, 'number:2'), '42.00')
assert.equal(normalizeCellValue(null, 'integer'), '')

assert.equal(isSessionExpiredSignal({ status: 401, url: 'https://fr.tz.com.cn/view/report' }), true)
assert.equal(isSessionExpiredSignal({ status: 200, url: 'https://fr.tz.com.cn/webroot/decision/login' }), true)
assert.equal(isSessionExpiredSignal({ status: 200, url: 'https://fr.tz.com.cn/view/report', body: '<input placeholder="请输入账号">' }), true)
assert.equal(isSessionExpiredSignal({ status: 200, url: 'https://fr.tz.com.cn/view/report', body: '[{"fr_submitinfo":{"success":true}}]' }), false)

const sidParams = getReportViewParams('https://fr.tz.com.cn/webroot/decision/view/report?op=fr_write&cmd=read_w_content&sessionID=987654')
assert.equal(extractSessionId(sidParams, ''), '987654')
assert.equal(extractSessionId(null, 'https://fr.tz.com.cn/webroot/decision/view/report?sessionid=abc'), 'abc')

// 10. PM5: Non-positional selectors & template anchor / readonly guard
assert.equal(escapeRegExp('滨海公司(测试).[1]'), '滨海公司\\(测试\\)\\.\\[1\\]')
const dateSel = buildDateWidgetInputSelector('REPORTDATE')
assert.equal(dateSel.includes('[widgetname="REPORTDATE"] input'), true)
assert.equal(dateSel.includes('[widgetname="reportdate"] input'), true)
assert.equal(dateSel.includes('input[name="REPORTDATE"]'), true)
assert.equal(dateSel.includes('.fr-trigger-editor input'), true)

const validFields = [
  { cell: 'L1', label: '排班' },
  { cell: 'E7', label: '工作令' },
  { cell: 'F7', label: '用户' },
  { cell: 'G7', label: '数量（张）' },
  { cell: 'H7', label: '下料（吨）' },
]
assert.deepEqual(
  evaluateTemplateAnchorResult(
    {
      anchorK1: '班',
      cells: {
        L1: { found: true, readonly: false },
        E7: { found: true, readonly: false },
        F7: { found: true, readonly: false },
        G7: { found: true, readonly: false },
        H7: { found: true, readonly: false },
      },
    },
    validFields,
  ),
  { ok: true },
)

const anchorMismatch = evaluateTemplateAnchorResult(
  {
    anchorK1: '日期',
    cells: {
      L1: { found: true, readonly: false },
      E7: { found: true, readonly: false },
      F7: { found: true, readonly: false },
      G7: { found: true, readonly: false },
      H7: { found: true, readonly: false },
    },
  },
  validFields,
)
assert.equal(anchorMismatch.ok, false)
assert.equal(anchorMismatch.errorCode, 'TemplateAnchorMismatch')

const missingCell = evaluateTemplateAnchorResult(
  {
    anchorK1: '班',
    cells: {
      L1: { found: true, readonly: false },
      E7: { found: false, readonly: false },
    },
  },
  validFields,
)
assert.equal(missingCell.ok, false)
assert.equal(missingCell.errorCode, 'TemplateAnchorMismatch')

const readonlyCell = evaluateTemplateAnchorResult(
  {
    anchorK1: '班',
    cells: {
      L1: { found: true, readonly: false },
      E7: { found: true, readonly: false },
      F7: { found: true, readonly: false },
      G7: { found: true, readonly: false },
      H7: { found: true, readonly: true },
    },
  },
  validFields,
)
assert.equal(readonlyCell.ok, false)
assert.equal(readonlyCell.errorCode, 'TemplateCellReadonly')

// 11. PM5 Section 4.2: Invalid-credentials circuit breaker & detached frame resilience
const captchaAuth = evaluateWriteAuthOutcome({
  hasAccountInput: true,
  hasCaptcha: true,
  errorText: '',
  currentUrl: 'https://fr.tz.com.cn/webroot/decision/login',
})
assert.equal(captchaAuth.ok, false)
assert.equal(captchaAuth.errorCode, 'SessionExpired')
assert.ok(captchaAuth.message.includes('验证码'))

const badCredAuth = evaluateWriteAuthOutcome({
  hasAccountInput: true,
  hasCaptcha: false,
  errorText: '账号或密码错误',
  currentUrl: 'https://fr.tz.com.cn/webroot/decision/login',
})
assert.equal(badCredAuth.ok, false)
assert.equal(badCredAuth.errorCode, 'SessionExpired')
assert.ok(badCredAuth.message.includes('内网自动登录失败'))

const stillLoginAuth = evaluateWriteAuthOutcome({
  hasAccountInput: false,
  hasCaptcha: false,
  errorText: '',
  currentUrl: 'https://fr.tz.com.cn/webroot/decision/login',
})
assert.equal(stillLoginAuth.ok, false)
assert.equal(stillLoginAuth.errorCode, 'SessionExpired')

assert.deepEqual(
  evaluateWriteAuthOutcome({
    hasAccountInput: false,
    hasCaptcha: false,
    errorText: '',
    currentUrl: 'https://fr.tz.com.cn/webroot/decision/view/report',
  }),
  { ok: true },
)

async function runAsyncChecks() {
  const mockPage = { url: () => 'https://fr.tz.com.cn/webroot/decision' }
  const detachedFrame = { isDetached: () => true, url: () => 'https://fr.tz.com.cn/webroot/decision/view/report' }
  const healedFrame = {
    isDetached: () => false,
    url: () => 'https://fr.tz.com.cn/webroot/decision/view/report',
    locator: () => ({ count: async () => 1 }),
  }
  let reacquiredCount = 0
  const healedResult = await ensureActiveWriteFrame(
    mockPage,
    detachedFrame,
    { queryButton: '#fr-btn-Search' },
    5000,
    async () => {
      reacquiredCount += 1
      return healedFrame
    },
  )
  assert.equal(reacquiredCount, 1)
  assert.equal(healedResult.ok, true)
  assert.equal(healedResult.frame, healedFrame)

  const expiredPageResult = await ensureActiveWriteFrame(
    { url: () => 'https://fr.tz.com.cn/webroot/decision/login' },
    healedFrame,
    { queryButton: '#fr-btn-Search' },
    5000,
  )
  assert.equal(expiredPageResult.ok, false)
  assert.equal(expiredPageResult.errorCode, 'SessionExpired')

  // 12. PM6: Worker NDJSON protocol helpers
  const parsedCmd = parseWorkerCommandLine('{"type":"write","requestId":"req-1","payload":{"reportDate":"2026-12-30"}}')
  assert.deepEqual(parsedCmd, {
    type: 'write',
    requestId: 'req-1',
    payload: { reportDate: '2026-12-30' },
  })
  assert.equal(parseWorkerCommandLine('   '), null)
  assert.throws(() => parseWorkerCommandLine('{"payload":{}}'))
  assert.equal(
    formatWorkerMessage('stage', 'req-1', { stage: 'submitting' }),
    '{"type":"stage","stage":"submitting","requestId":"req-1"}',
  )

  // 13. PM6: Cookie extraction & persistent context cache dir resolution
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fr-pm6-check-'))
  try {
    const authFile = path.join(tmpDir, 'ProductionAssistant', 'Development', 'runtime', 'auth', 'finereport-state.json')
    fs.mkdirSync(path.dirname(authFile), { recursive: true })
    fs.writeFileSync(
      authFile,
      JSON.stringify({
        cookies: [
          { name: 'JSESSIONID', value: 'abc', domain: 'fr.tz.com.cn', path: '/' },
          { name: '', value: 'bad', domain: 'fr.tz.com.cn' },
          { name: 'noDomain', value: 'bad' },
        ],
      }),
      'utf8',
    )
    const cookies = extractCookiesFromStorageState(authFile)
    assert.equal(cookies.length, 1)
    assert.equal(cookies[0].name, 'JSESSIONID')

    let addedCookies = null
    const syncedCount = await syncCookiesToPersistentContext(
      { addCookies: async list => { addedCookies = list } },
      authFile,
    )
    assert.equal(syncedCount, 1)
    assert.equal(addedCookies[0].value, 'abc')

    assert.equal(
      resolveWriteBrowserCacheDir({ authStatePath: authFile }),
      path.join(tmpDir, 'ProductionAssistant', 'Development', 'runtime', 'browser-cache', 'finereport-write'),
    )
    assert.equal(
      resolveWriteBrowserCacheDir({ browserCacheDir: 'D:\\custom-cache', authStatePath: authFile }),
      'D:\\custom-cache',
    )
    assert.equal(shouldWriteDiagLog({ authStatePath: authFile }), true)

    // 14. PM6: Conservative static resource interception
    const abortUrls = [
      'https://fr.tz.com.cn/webroot/logo.png',
      'https://fr.tz.com.cn/webroot/anim.gif?v=1',
      'https://fr.tz.com.cn/webroot/bg.jpg',
      'https://fr.tz.com.cn/webroot/pic.webp',
      'https://fr.tz.com.cn/favicon.ico',
      'https://fr.tz.com.cn/fonts/icon.woff2',
      'https://fr.tz.com.cn/webroot/decision/view/report?op=toolbar_icon&id=1',
      'https://fr.tz.com.cn/webroot/decision/view/report?op=get_openVideo_settings',
      'https://fr.tz.com.cn/webroot/decision/view/report?op=js_log&cmd=err',
    ]
    for (const url of abortUrls) {
      assert.equal(shouldAbortWriteResourceRequest(url), true, `Expected abort for ${url}`)
    }
    const allowUrls = [
      'https://fr.tz.com.cn/webroot/decision/view/report?op=fr_write&cmd=read_w_content',
      'https://fr.tz.com.cn/webroot/decision/view/report?op=fr_write&cmd=submit_w_report',
      'https://fr.tz.com.cn/webroot/decision/view/report?op=emb&resource=/com/fr/web/core/js/fr.js',
      'https://fr.tz.com.cn/webroot/decision/view/report?op=resource&resource=/a.css',
    ]
    for (const url of allowUrls) {
      assert.equal(shouldAbortWriteResourceRequest(url), false, `Expected allow for ${url}`)
    }

    // 15. PM6: Batch 5-cell planning & API vs selective DOM fallback classification
    const batchFields = [
      { cell: 'L1', label: '排班', value: '双班', format: 'text', onEmpty: 'fail' },
      { cell: 'E7', label: '工作令', value: 'WO-1', format: 'text', onEmpty: 'fail' },
      { cell: 'F7', label: '用户', value: '客户A', format: 'text', onEmpty: 'fail' },
      { cell: 'G7', label: '数量（张）', value: '10', format: 'integer', onEmpty: 'fail' },
      { cell: 'H7', label: '下料（吨）', value: '12.50', format: 'number:2', onEmpty: 'fail' },
    ]
    const unchangedSnapshot = {
      anchorK1: '班',
      summaryA4: '当日汇总',
      globalIsDirty: false,
      cells: {
        L1: { found: true, readonly: false, value: '双班' },
        E7: { found: true, readonly: false, value: 'WO-1' },
        F7: { found: true, readonly: false, value: '客户A' },
        G7: { found: true, readonly: false, value: '10' },
        H7: { found: true, readonly: false, value: '12.5' },
      },
    }
    const unchangedPlan = planCellWrites(unchangedSnapshot, batchFields, true)
    assert.equal(unchangedPlan.ok, true)
    assert.equal(unchangedPlan.cellsToWrite.length, 0)
    assert.equal(unchangedPlan.skippedCells.length, 5)

    const partialSnapshot = {
      ...unchangedSnapshot,
      cells: {
        ...unchangedSnapshot.cells,
        G7: { found: true, readonly: false, value: '8' },
        H7: { found: true, readonly: false, value: '9.00' },
      },
    }
    const partialPlan = planCellWrites(partialSnapshot, batchFields, true)
    assert.equal(partialPlan.ok, true)
    assert.deepEqual(partialPlan.cellsToWrite.map(c => c.cell), ['G7', 'H7'])
    assert.deepEqual(partialPlan.skippedCells, ['L1', 'E7', 'F7'])

    const classified = classifyBatchWriteResults(partialPlan.cellsToWrite, {
      G7: { usedApi: true, readBack: '10', isDirty: true, afterDom: { found: true } },
      H7: { usedApi: true, readBack: '12.5', isDirty: false, afterDom: { found: true } },
    })
    assert.deepEqual(classified.apiSucceeded.map(x => x.item.cell), ['G7'])
    assert.deepEqual(classified.fallbackCells.map(x => x.cell), ['H7'])

    // 16. PM6: Direct URL sanitization & cache roundtrip
    assert.equal(
      sanitizeDirectReportUrl('https://fr.tz.com.cn:8443/webroot/decision/view/report?viewlet=cut.cpt&op=write&sessionID=999&_=123'),
      'https://fr.tz.com.cn:8443/webroot/decision/view/report?viewlet=cut.cpt&op=write',
    )
    assert.equal(sanitizeDirectReportUrl('https://fr.tz.com.cn:8443/webroot/decision/login'), null)

    const cachePath = path.join(tmpDir, 'direct-url.json')
    const cacheKey = buildDirectUrlCacheKey('https://fr.tz.com.cn:8443/webroot/decision', {
      entryId: 'entry-1',
      reportPath: ['制造部', '滨海', '下料'],
    })
    assert.equal(
      writeDirectUrlCache(cachePath, cacheKey, 'https://fr.tz.com.cn:8443/webroot/decision/view/report?viewlet=cut.cpt&sessionID=abc'),
      true,
    )
    assert.equal(
      readDirectUrlCache(cachePath, cacheKey),
      'https://fr.tz.com.cn:8443/webroot/decision/view/report?viewlet=cut.cpt',
    )
    assert.equal(clearDirectUrlCache(cachePath, cacheKey), true)
    assert.equal(readDirectUrlCache(cachePath, cacheKey), null)

    // 17. PM6: timingsMs structure
    const tracker = createWriteTimingsTracker({ workerReused: true, directUrlUsed: true })
    tracker.mark('queryMs', 120.4)
    tracker.mark('totalMs', 540.6)
    assert.deepEqual(tracker.finalize(), {
      workerReused: true,
      directUrlUsed: true,
      launchMs: 0,
      authAndNavMs: 0,
      queryMs: 120,
      readDiffMs: 0,
      writeMs: 0,
      submitMs: 0,
      readbackMs: 0,
      totalMs: 541,
    })
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

runAsyncChecks()
  .then(() => {
    console.log('FineReport runner pure helper checks passed.')
  })
  .catch(err => {
    console.error(err)
    process.exitCode = 1
  })
