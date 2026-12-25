const assert = require('node:assert/strict')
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
}

runAsyncChecks()
  .then(() => {
    console.log('FineReport runner pure helper checks passed.')
  })
  .catch(err => {
    console.error(err)
    process.exitCode = 1
  })
