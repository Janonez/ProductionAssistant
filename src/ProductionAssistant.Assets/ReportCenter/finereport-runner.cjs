const fs = require('fs')
const os = require('os')
const path = require('path')
const readline = require('readline')

let chromiumCache = null
function getChromium() {
  if (!chromiumCache) {
    chromiumCache = require('playwright').chromium
  }
  return chromiumCache
}

let config = {}
const emit = data => process.stdout.write(`${JSON.stringify(data)}\n`)

async function findReportFrame(page) {
  const deadline = Date.now() + config.queryTimeoutSeconds * 1000
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      if (frame !== page.mainFrame() && await frame.locator('#fr-btn-FORMSUBMIT0').count()) return frame
    }
    await page.waitForTimeout(200)
  }
  throw new Error('未找到 FineReport 报表 iframe')
}

async function loginIfNeeded(page) {
  const account = page.getByRole('textbox', { name: '请输入账号' })
  if (!config.username || !config.password || !await account.count()) return
  await account.fill(config.username)
  await page.getByRole('textbox', { name: '请输入密码' }).fill(config.password)
  await page.getByRole('button', { name: '登录' }).click()
}

async function openReport(page) {
  await page.goto(config.reportUrl, { waitUntil: 'domcontentloaded' })
  await loginIfNeeded(page)
  await page.waitForURL(url => url.hostname.toLowerCase().includes('fr.tz.com.cn'), { timeout: 10 * 60 * 1000 })
  await page.locator('.bi-basic-button.cursor-pointer.bi-node').click({ timeout: config.queryTimeoutSeconds * 1000 })
  await page.locator('div').filter({ hasText: new RegExp(`^${config.reportPath[1]}$`) }).nth(1).click({ timeout: config.queryTimeoutSeconds * 1000 })
  await page.locator('div').filter({ hasText: new RegExp(`^${config.reportPath[2]}$`) }).first().click({ timeout: config.queryTimeoutSeconds * 1000 })
  return findReportFrame(page)
}

function buildLaunchOptions(reportUrl) {
  let host = ''
  try {
    host = new URL(reportUrl).hostname
  } catch {
    host = ''
  }
  const bypassList = Array.from(
    new Set([host, '*.tz.com.cn', 'localhost', '127.0.0.1', '<local>'].filter(Boolean)),
  ).join(';')
  return {
    headless: true,
    args: [`--proxy-bypass-list=${bypassList}`],
  }
}

async function authenticate() {
  const chromium = getChromium()
  const browser = await chromium.launch(buildLaunchOptions(config.reportUrl))
  try {
    const context = await browser.newContext({ locale: 'zh-CN' })
    const page = await context.newPage()
    await page.goto(config.reportUrl, { waitUntil: 'domcontentloaded' })
    await loginIfNeeded(page)
    await page.waitForURL(url => url.hostname.toLowerCase().includes('fr.tz.com.cn'), { timeout: 10 * 60 * 1000 })
    fs.mkdirSync(path.dirname(config.authStatePath), { recursive: true })
    await context.storageState({ path: config.authStatePath })
    emit({ type: 'result', data: { authenticated: true } })
  } finally {
    await browser.close()
  }
}

async function exportDate(page, frame, reportDate, current, total) {
  let stage = '设置填报日期'
  try {
    emit({ type: 'progress', data: { stage: 'collect', current, total, message: `${reportDate} 正在设置填报日期` } })
    const dateInput = frame.getByRole('textbox').nth(2)
    await dateInput.click()
    await dateInput.press('ControlOrMeta+a')
    await dateInput.fill(reportDate)

    stage = '等待查询刷新'
    emit({ type: 'progress', data: { stage: 'collect', current, total, message: `${reportDate} 正在查询报表` } })
    const refreshPromise = page.waitForResponse(response => {
      const url = new URL(response.url())
      return url.pathname.endsWith('/view/report') && url.searchParams.get('op') === 'fr_write' && url.searchParams.get('cmd') === 'read_w_content'
    }, { timeout: config.queryTimeoutSeconds * 1000 })
    await frame.locator('#fr-btn-FORMSUBMIT0').click()
    const refresh = await refreshPromise
    if (!refresh.ok()) throw new Error(`报表刷新失败：HTTP ${refresh.status()}`)
    await refresh.finished()
    await page.waitForTimeout(1000)

    stage = '检测导出按钮'
    emit({ type: 'progress', data: { stage: 'collect', current, total, message: `${reportDate} 正在展开导出菜单` } })
    const exportButton = frame.getByText('导出', { exact: true })
    await exportButton.waitFor({ state: 'visible', timeout: 10000 })
    stage = '点击导出按钮'
    await exportButton.click()

    stage = '检测 Excel 菜单'
    const excelMenu = frame.locator('div').filter({ hasText: 'Excel' }).nth(1)
    await excelMenu.waitFor({ state: 'visible', timeout: 10000 })
    stage = '展开 Excel 菜单'
    await excelMenu.hover()

    stage = '检测分页导出菜单'
    const pageExportButton = frame.locator('div').filter({ hasText: '分页导出' }).nth(1)
    await pageExportButton.waitFor({ state: 'visible', timeout: 10000 })
    stage = '点击分页导出并等待下载'
    emit({ type: 'progress', data: { stage: 'collect', current, total, message: `${reportDate} 正在下载 Excel` } })
    const downloadPromise = page.waitForEvent('download', { timeout: config.downloadTimeoutSeconds * 1000 })
    await pageExportButton.click()
    const download = await downloadPromise

    stage = '保存下载文件'
    const [year, month] = reportDate.split('-')
    const directory = path.join(config.sourceRoot, config.rawFolder, `${year}年`, `${month}月`)
    const target = path.join(directory, `加工_${reportDate}.xlsx`)
    await download.saveAs(target)
    if (!fs.statSync(target).size) throw new Error('下载文件为空')
    emit({ type: 'progress', data: { stage: 'collect', current: current + 1, total, message: `${reportDate} 导出完成` } })
    return target
  } catch (error) {
    throw new Error(`${reportDate} ${stage}失败：${error.message}`)
  }
}

async function collect() {
  const chromium = getChromium()
  const browser = await chromium.launch(buildLaunchOptions(config.reportUrl))
  const succeeded = []
  const failures = []
  try {
    const context = await browser.newContext({ locale: 'zh-CN', storageState: config.authStatePath, acceptDownloads: true })
    const page = await context.newPage()
    emit({ type: 'progress', data: { stage: 'prepare', current: 0, total: config.reportDates.length, message: '正在进入加工日报' } })
    let frame = await openReport(page)
    for (let index = 0; index < config.reportDates.length; index++) {
      const reportDate = config.reportDates[index]
      let lastError
      for (let attempt = 1; attempt <= Math.max(1, config.retryCount); attempt++) {
        try {
          if (attempt > 1) frame = await openReport(page)
          succeeded.push({ reportDate, path: await exportDate(page, frame, reportDate, index, config.reportDates.length) })
          lastError = undefined
          break
        } catch (error) {
          lastError = error
        }
      }
      if (lastError) failures.push({ reportDate, error: lastError.message })
    }
    emit({ type: 'result', data: { succeeded, failures } })
  } finally {
    await browser.close()
  }
}

function isNetworkError(error) {
  const msg = String(error && error.message ? error.message : error || '')
  return /ERR_CONNECTION|ERR_NAME_NOT_RESOLVED|ERR_TIMED_OUT|ERR_NETWORK|ERR_INTERNET_DISCONNECTED|NS_ERROR_|ECONNREFUSED|ETIMEDOUT|ENOTFOUND/i.test(msg)
}

function normalizeCellValue(raw, format) {
  let unwrapped = raw
  if (unwrapped && typeof unwrapped === 'object') {
    if ('value' in unwrapped) unwrapped = unwrapped.value
    else if ('text' in unwrapped) unwrapped = unwrapped.text
  }
  const str = unwrapped == null
    ? ''
    : String(unwrapped).replace(/\r\n?/g, '\n').trim()
  if (format === 'integer') {
    if (!str) return ''
    const num = Number(str.replace(/,/g, ''))
    return Number.isFinite(num) ? String(Math.round(num)) : str
  }
  if (format === 'number:2') {
    if (!str) return ''
    const num = Number(str.replace(/,/g, ''))
    return Number.isFinite(num) ? num.toFixed(2) : str
  }
  return str
}

function isSessionExpiredSignal(signal) {
  if (!signal || typeof signal !== 'object') return false
  if (signal.status === 401) return true
  const url = String(signal.url || '').toLowerCase()
  if (url.includes('/login') || url.includes('decision/login')) return true
  const body = String(signal.body || '')
  if (body && (body.includes('请输入账号') || body.includes('请输入密码'))) return true
  return false
}

function extractSessionId(params, rawUrl) {
  try {
    if (params && typeof params.get === 'function') {
      const sid = params.get('sessionID') || params.get('sessionid')
      if (sid) return String(sid).trim()
    }
    if (rawUrl) {
      const u = new URL(rawUrl)
      const sid = u.searchParams.get('sessionID') || u.searchParams.get('sessionid')
      if (sid) return String(sid).trim()
    }
  } catch {
    // ignore
  }
  return null
}

function emitWriteResult(result, requestId = null) {
  const payload = {
    type: 'result',
    data: {
      ok: Boolean(result.ok),
      outcome: result.outcome || (result.ok ? 'synced' : 'failed'),
      errorCode: result.errorCode || null,
      message: result.message || '',
      unchanged: Boolean(result.unchanged),
      updatedCells: Array.isArray(result.updatedCells) ? result.updatedCells : [],
      skippedCells: Array.isArray(result.skippedCells) ? result.skippedCells : [],
      mismatches: Array.isArray(result.mismatches) ? result.mismatches : [],
    },
  }
  if (result.timingsMs) {
    payload.data.timingsMs = result.timingsMs
  }
  if (requestId) {
    payload.requestId = requestId
  }
  emit(payload)
}

function emitWorkerStage(requestId, stage) {
  if (!requestId) return
  emit({ type: 'stage', requestId, stage })
}

function evaluateWriteAuthOutcome({ hasAccountInput, hasCaptcha, errorText, currentUrl } = {}) {
  if (hasCaptcha) {
    return {
      ok: false,
      errorCode: 'SessionExpired',
      message: '内网自动登录失败，登录页出现验证码，请检查账号密码是否已变更',
    }
  }
  if (String(errorText || '').trim()) {
    return {
      ok: false,
      errorCode: 'SessionExpired',
      message: '内网自动登录失败，请检查账号密码是否已变更',
    }
  }
  if (hasAccountInput || isSessionExpiredSignal({ url: currentUrl })) {
    return {
      ok: false,
      errorCode: 'SessionExpired',
      message: '内网自动登录失败，请检查账号密码是否已变更',
    }
  }
  return { ok: true }
}

async function ensureWriteAuthenticated(page, context, timeoutMs, cfg = config) {
  try {
    await page.goto(cfg.reportUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs })
  } catch (error) {
    if (isNetworkError(error)) {
      return { ok: false, errorCode: 'NetworkUnreachable', message: '无法连接内网系统，请检查网络后重试' }
    }
    throw error
  }

  const account = page.getByRole('textbox', { name: '请输入账号' })
  if (await account.count()) {
    if (!cfg.username || !cfg.password) {
      return { ok: false, errorCode: 'SessionExpired', message: '内网会话已过期且未配置登录凭据，请前往设置重新登录' }
    }
    const captchaLocator = page.locator('img[src*="captcha" i], img[src*="verify" i], input[placeholder*="验证码"]')
    if (await captchaLocator.first().isVisible().catch(() => false)) {
      return evaluateWriteAuthOutcome({
        hasAccountInput: true,
        hasCaptcha: true,
        errorText: '',
        currentUrl: page.url(),
      })
    }

    // Single-attempt auto-login circuit breaker: never retry login in the same process.
    await account.fill(cfg.username)
    await page.getByRole('textbox', { name: '请输入密码' }).fill(cfg.password)
    await page.getByRole('button', { name: '登录' }).click()
    const errorLocator = page.locator('.fr-login-error, .bi-msg-toast, .error-msg, [role="alert"]').first()
    try {
      await Promise.race([
        page.waitForURL(
          url => url.hostname.toLowerCase().includes('fr.tz.com.cn') && !url.pathname.toLowerCase().includes('login'),
          { timeout: Math.min(timeoutMs, 15000) },
        ),
        errorLocator.waitFor({ state: 'visible', timeout: Math.min(timeoutMs, 15000) }).catch(() => {}),
      ])
      await page.waitForTimeout(100)
    } catch {
      // Fall through to structured outcome check below.
    }

    const hasAccountInput = (await account.count().catch(() => 0)) > 0
    const hasCaptcha = await captchaLocator.first().isVisible().catch(() => false)
    const errorText = await errorLocator.innerText().catch(() => '')
    const authOutcome = evaluateWriteAuthOutcome({
      hasAccountInput,
      hasCaptcha,
      errorText,
      currentUrl: page.url(),
    })
    if (!authOutcome.ok) {
      return authOutcome
    }
    if (cfg.authStatePath) {
      fs.mkdirSync(path.dirname(cfg.authStatePath), { recursive: true })
      await context.storageState({ path: cfg.authStatePath })
    }
  }

  return { ok: true }
}

async function findTargetWriteFrame(page, target, timeoutMs, options = {}) {
  const allowMainFrame = Boolean(options && options.allowMainFrame)
  const pollMs = Number(options && options.pollMs) > 0 ? Number(options.pollMs) : 80
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      if (frame === page.mainFrame() || frame.isDetached()) continue
      const url = frame.url() || ''
      if (target.entryId && url.includes(target.entryId) && await frame.locator(target.queryButton).count().catch(() => 0)) {
        return frame
      }
    }
    for (const frame of page.frames()) {
      if (frame !== page.mainFrame() && !frame.isDetached() && await frame.locator(target.queryButton).count().catch(() => 0)) {
        return frame
      }
    }
    if (allowMainFrame) {
      const mainFrame = page.mainFrame()
      if (mainFrame && !mainFrame.isDetached() && await mainFrame.locator(target.queryButton).count().catch(() => 0)) {
        return mainFrame
      }
    }
    await page.waitForTimeout(pollMs)
  }
  throw new Error('未找到 FineReport 填报 iframe')
}

function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function buildDateWidgetInputSelector(widgetName) {
  const raw = String(widgetName || 'REPORTDATE').trim() || 'REPORTDATE'
  const variants = Array.from(new Set([raw, raw.toUpperCase(), raw.toLowerCase()]))
  const selectors = []
  for (const name of variants) {
    selectors.push(`[widgetname="${name}"] input`)
    selectors.push(`input[name="${name}"]`)
  }
  selectors.push('.fr-trigger-editor input')
  return selectors.join(', ')
}

async function locateDateWidgetInput(frame, widgetName) {
  const selector = buildDateWidgetInputSelector(widgetName)
  const scoped = frame.locator(selector).first()
  if (await scoped.count().catch(() => 0)) {
    return scoped
  }
  return frame.locator('input.fr-texteditor, input[type="text"]').first()
}

async function locateNavDirectoryItem(page, label) {
  const pattern = new RegExp(`^${escapeRegExp(label)}$`)
  const containerSelector = '.dec-frame-platform-directory, .bi-v-tape, .bi-tree, [role="tree"]'
  const scoped = page.locator(containerSelector).locator('div, span').filter({ hasText: pattern }).first()
  if (await scoped.count().catch(() => 0)) {
    return scoped
  }
  return page.locator('div').filter({ hasText: pattern }).last()
}

function evaluateTemplateAnchorResult(snapshot, targetFields) {
  const fields = Array.isArray(targetFields) ? targetFields : []
  const hasShiftCell = fields.some(f => f && String(f.cell || '').toUpperCase() === 'L1')
  if (hasShiftCell) {
    const anchorK1 = snapshot && snapshot.anchorK1 != null ? String(snapshot.anchorK1).trim() : ''
    if (!anchorK1.includes('班')) {
      return {
        ok: false,
        errorCode: 'TemplateAnchorMismatch',
        message: `内网报表模板结构异常：预期 K1 为「班」表头锚点，实际为「${anchorK1 || '空'}」，已停止写入。`,
      }
    }
  }

  const cellStates = (snapshot && snapshot.cells) || {}
  for (const field of fields) {
    if (!field || !field.cell) continue
    const state = cellStates[field.cell]
    if (!state || !state.found) {
      return {
        ok: false,
        errorCode: 'TemplateAnchorMismatch',
        message: `内网报表未找到目标单元格 ${field.cell}（${field.label || field.cell}），可能模板已调整，已停止写入。`,
      }
    }
    if (state.readonly) {
      return {
        ok: false,
        errorCode: 'TemplateCellReadonly',
        message: `内网报表单元格 ${field.cell}（${field.label || field.cell}）当前为只读或已锁定，无法写入。`,
      }
    }
  }

  return { ok: true }
}

async function verifyWriteTemplateAnchor(frame, fields) {
  const targetCells = (Array.isArray(fields) ? fields : []).map(f => f && f.cell).filter(Boolean)
  const snapshot = await frame.evaluate(cells => {
    const readCellText = cell => {
      try {
        const g = typeof _g === 'function' ? _g() : null
        if (g && typeof g.getCellValue === 'function') {
          const v = g.getCellValue(cell)
          if (v !== null && v !== undefined && String(v).trim() !== '') return String(v).trim()
        }
        const td = document.querySelector(`td[id^="${cell}-"]`)
        return td ? String(td.innerText || td.textContent || '').replace(/\u00a0/g, ' ').trim() : ''
      } catch {
        return ''
      }
    }

    const cellStates = {}
    for (const cell of cells) {
      const td = document.querySelector(`td[id^="${cell}-"]`)
      if (!td) {
        cellStates[cell] = { found: false, readonly: false }
        continue
      }
      const cls = String(td.className || '')
      const readonlyAttr = td.getAttribute('readonly')
      const disabledAttr = td.getAttribute('disabled')
      const ariaReadonly = td.getAttribute('aria-readonly')
      const isReadonly =
        /\b(readonly|fr-readonly|x-readonly|cell-readonly)\b/i.test(cls) ||
        readonlyAttr === 'true' ||
        readonlyAttr === 'readonly' ||
        disabledAttr === 'true' ||
        disabledAttr === 'disabled' ||
        ariaReadonly === 'true'
      cellStates[cell] = { found: true, readonly: isReadonly }
    }

    return {
      anchorK1: readCellText('K1'),
      cells: cellStates,
    }
  }, targetCells)

  return evaluateTemplateAnchorResult(snapshot, fields)
}

async function waitForInitialReportLoad(page, frame, target, initialReadPromise, timeoutMs) {
  const readyDeadline = Date.now() + Math.min(timeoutMs, 10000)
  while (Date.now() < readyDeadline) {
    const widgetReady = await frame.evaluate(widgetName => {
      try {
        const g = typeof _g === 'function' ? _g() : null
        const widget =
          (g && g.parameterEl && typeof g.parameterEl.getWidgetByName === 'function'
            ? g.parameterEl.getWidgetByName(widgetName)
            : null) ||
          (g && typeof g.getWidgetByName === 'function' ? g.getWidgetByName(widgetName) : null)
        return Boolean(widget && typeof widget.setValue === 'function')
      } catch {
        return false
      }
    }, target.dateWidget).catch(() => false)
    if (widgetReady) break
    const dateInput = await locateDateWidgetInput(frame, target.dateWidget)
    const textboxVisible = await dateInput.isVisible().catch(() => false)
    if (textboxVisible) break
    await page.waitForTimeout(80)
  }

  if (initialReadPromise) {
    const initialRes = await Promise.race([
      initialReadPromise,
      new Promise(resolve => setTimeout(() => resolve(null), 2500)),
    ])
    if (initialRes && typeof initialRes.finished === 'function') {
      await initialRes.finished().catch(() => {})
      await waitForReportTableReady(frame, [], Math.min(timeoutMs, 2000))
    }
  }
}

async function openWriteReportFrame(page, target, timeoutMs) {
  let initialReadResolve = null
  const initialReadPromise = new Promise(resolve => { initialReadResolve = resolve })
  const initialReadHandler = response => {
    try {
      const params = getReportViewParams(response.request())
      if (params && params.get('op') === 'fr_write' && params.get('cmd') === 'read_w_content') {
        page.off('response', initialReadHandler)
        initialReadResolve(response)
      }
    } catch {
      // ignore
    }
  }
  page.on('response', initialReadHandler)

  try {
    const reportPath = Array.isArray(target.reportPath) ? target.reportPath : []
    if (reportPath.length >= 3) {
      await page.locator('.bi-basic-button.cursor-pointer.bi-node').click({ timeout: timeoutMs })
      const level1 = await locateNavDirectoryItem(page, reportPath[1])
      await level1.click({ timeout: timeoutMs })
      const level2 = await locateNavDirectoryItem(page, reportPath[2])
      await level2.click({ timeout: timeoutMs })
    }
    const frame = await findTargetWriteFrame(page, target, timeoutMs)
    await waitForInitialReportLoad(page, frame, target, initialReadPromise, timeoutMs)
    return frame
  } finally {
    page.off('response', initialReadHandler)
  }
}

function getReportViewParams(reqOrUrl) {
  try {
    const rawUrl = typeof reqOrUrl === 'string' ? reqOrUrl : reqOrUrl.url()
    const parsedUrl = new URL(rawUrl)
    if (!parsedUrl.pathname.includes('/view/report')) return null
    const params = new URLSearchParams(parsedUrl.search)
    if (typeof reqOrUrl !== 'string' && typeof reqOrUrl.postData === 'function') {
      const postData = reqOrUrl.postData()
      if (postData) {
        for (const [k, v] of new URLSearchParams(postData)) {
          if (!params.has(k)) params.set(k, v)
        }
      }
    }
    return params
  } catch {
    return null
  }
}

function unwrapFineReportReceipt(raw, preferredKey) {
  if (raw == null) return { parsed: false, payload: null }
  let value = raw
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return { parsed: false, payload: '' }
    try {
      value = JSON.parse(trimmed)
    } catch {
      return { parsed: false, payload: trimmed }
    }
  }
  if (typeof value === 'string') {
    const inner = value.trim()
    if (!inner) return { parsed: false, payload: '' }
    try {
      value = JSON.parse(inner)
    } catch {
      return { parsed: false, payload: inner }
    }
  }

  if (Array.isArray(value)) {
    if (preferredKey) {
      const match = value.find(item => item && typeof item === 'object' && item[preferredKey] !== undefined)
      if (match) return { parsed: true, payload: match[preferredKey] }
    }
    const known = value.find(
      item => item && typeof item === 'object' && (item.fr_submitinfo !== undefined || item.fr_verifyinfo !== undefined || item.success !== undefined),
    )
    if (known) {
      if (known.fr_submitinfo !== undefined) return { parsed: true, payload: known.fr_submitinfo }
      if (known.fr_verifyinfo !== undefined) return { parsed: true, payload: known.fr_verifyinfo }
      return { parsed: true, payload: known }
    }
    const firstObj = value.find(item => item && typeof item === 'object')
    return { parsed: true, payload: firstObj || null }
  }

  if (value && typeof value === 'object') {
    if (preferredKey && value[preferredKey] !== undefined) {
      return { parsed: true, payload: value[preferredKey] }
    }
    return { parsed: true, payload: value }
  }

  return { parsed: true, payload: value }
}

function parseFineReportInfo(raw, preferredKey) {
  const unwrapped = unwrapFineReportReceipt(raw, preferredKey)
  if (!unwrapped.parsed) {
    const msg = typeof unwrapped.payload === 'string' ? unwrapped.payload.slice(0, 120) : ''
    return { success: null, message: msg }
  }
  let obj = unwrapped.payload
  if (typeof obj === 'string') {
    const trimmed = obj.trim()
    if (!trimmed) return { success: null, message: '' }
    try {
      obj = JSON.parse(trimmed)
    } catch {
      return { success: null, message: trimmed.slice(0, 120) }
    }
  }
  if (Array.isArray(obj)) {
    obj = obj.find(item => item && typeof item === 'object') || null
  }
  if (typeof obj !== 'object' || obj === null) {
    return { success: null, message: '' }
  }
  const s = obj.success
  const success = s === true || s === 'true' ? true : s === false || s === 'false' ? false : null
  const msg = String(obj.info || obj.message || obj.msg || '').trim()
  return { success, message: msg }
}

function extractReportXmlCoords(postData) {
  if (!postData) return []
  let xml = ''
  try {
    xml = new URLSearchParams(postData).get('reportXML') || ''
  } catch {
    xml = ''
  }
  if (!xml && typeof postData === 'string' && postData.includes('<C ')) {
    xml = postData
  }
  if (!xml) return []
  const coords = new Set()
  const tagRegex = /<C\b[^>]*>/gi
  let match
  while ((match = tagRegex.exec(xml)) !== null) {
    const tag = match[0]
    const cMatch = /\bc="(\d+)"/i.exec(tag)
    const rMatch = /\br="(\d+)"/i.exec(tag)
    if (cMatch && rMatch) {
      coords.add(`(${cMatch[1]},${rMatch[1]})`)
      if (coords.size >= 12) break
    }
  }
  return Array.from(coords)
}

async function readCurrentDateWidgetValue(frame, widgetName) {
  const widgetVal = await frame.evaluate(name => {
    try {
      const g = typeof _g === 'function' ? _g() : null
      const widget =
        (g && g.parameterEl && typeof g.parameterEl.getWidgetByName === 'function'
          ? g.parameterEl.getWidgetByName(name)
          : null) ||
        (g && typeof g.getWidgetByName === 'function' ? g.getWidgetByName(name) : null)
      if (widget && typeof widget.getValue === 'function') {
        const v = widget.getValue()
        return v == null ? '' : String(v).trim()
      }
    } catch {
      // ignore
    }
    return null
  }, widgetName).catch(() => null)
  if (widgetVal !== null) return widgetVal
  const dateInput = await locateDateWidgetInput(frame, widgetName)
  return dateInput.inputValue().then(v => String(v || '').trim()).catch(() => '')
}

async function ensureActiveWriteFrame(page, currentFrame, target, timeoutMs, findFrameFn = findTargetWriteFrame) {
  if (isSessionExpiredSignal({ url: page.url() })) {
    return { ok: false, errorCode: 'SessionExpired', message: '内网会话已过期，请前往设置重新登录', frame: null }
  }
  try {
    if (currentFrame && !currentFrame.isDetached()) {
      const fUrl = currentFrame.url() || ''
      if (isSessionExpiredSignal({ url: fUrl })) {
        return { ok: false, errorCode: 'SessionExpired', message: '内网会话已过期，请前往设置重新登录', frame: null }
      }
      if (await currentFrame.locator(target.queryButton).count()) {
        return { ok: true, frame: currentFrame }
      }
    }
  } catch {
    // re-acquire active frame below
  }
  const refreshedFrame = await findFrameFn(page, target, timeoutMs, { allowMainFrame: true })
  if (isSessionExpiredSignal({ url: page.url() }) || isSessionExpiredSignal({ url: refreshedFrame.url() })) {
    return { ok: false, errorCode: 'SessionExpired', message: '内网会话已过期，请前往设置重新登录', frame: null }
  }
  return { ok: true, frame: refreshedFrame }
}

async function readCellValueSafe(frame, cell) {
  return frame.evaluate(targetCell => {
    try {
      const g = typeof _g === 'function' ? _g() : null
      if (g && typeof g.getCellValue === 'function') {
        const val = g.getCellValue(targetCell)
        if (val !== null && val !== undefined && String(val).trim() !== '') {
          return val
        }
        const td = document.querySelector(`td[id^="${targetCell}-"]`)
        if (td) {
          const text = String(td.innerText || td.textContent || '').replace(/\u00a0/g, ' ').trim()
          if (text !== '') return text
        }
        return val
      }
      const td = document.querySelector(`td[id^="${targetCell}-"]`)
      return td ? String(td.innerText || td.textContent || '').replace(/\u00a0/g, ' ').trim() : null
    } catch {
      return null
    }
  }, cell)
}

async function waitForReportTableReady(frame, fields, timeoutMs) {
  const sampleCells = (Array.isArray(fields) ? fields : [])
    .map(f => f && f.cell)
    .filter(Boolean)
    .slice(0, 5)
  const deadline = Date.now() + Math.min(timeoutMs, 8000)
  while (Date.now() < deadline) {
    const ready = await frame.evaluate(cells => {
      try {
        const g = typeof _g === 'function' ? _g() : null
        if (!g || typeof g.getCellValue !== 'function') return false
        if (cells.length === 0) return Boolean(document.querySelector('table.x-table'))
        return cells.some(c => Boolean(document.querySelector(`td[id^="${c}-"]`)))
      } catch {
        return false
      }
    }, sampleCells).catch(() => false)
    if (ready) return true
    await frame.page().waitForTimeout(50)
  }
  return false
}

async function queryWriteReportDate(page, frame, target, reportDate, timeoutMs, fields) {
  const preCheck = await ensureActiveWriteFrame(page, frame, target, timeoutMs)
  if (!preCheck.ok) {
    return { ok: false, errorCode: preCheck.errorCode, message: preCheck.message, sessionId: null, frame: null }
  }
  let activeFrame = preCheck.frame

  const dateSetByWidget = await activeFrame.evaluate(({ widgetName, dateVal }) => {
    try {
      const g = typeof _g === 'function' ? _g() : null
      const widget =
        (g && g.parameterEl && typeof g.parameterEl.getWidgetByName === 'function'
          ? g.parameterEl.getWidgetByName(widgetName)
          : null) ||
        (g && typeof g.getWidgetByName === 'function' ? g.getWidgetByName(widgetName) : null)
      if (widget && typeof widget.setValue === 'function') {
        widget.setValue(dateVal)
        return true
      }
    } catch {
      // fallback below
    }
    return false
  }, { widgetName: target.dateWidget, dateVal: reportDate })

  let verifiedDate = dateSetByWidget ? await readCurrentDateWidgetValue(activeFrame, target.dateWidget) : ''
  if (!dateSetByWidget || verifiedDate !== reportDate) {
    const dateInput = await locateDateWidgetInput(activeFrame, target.dateWidget)
    await dateInput.click()
    await dateInput.press('ControlOrMeta+a')
    await dateInput.fill(reportDate)
    await dateInput.press('Enter').catch(() => {})
    await dateInput.evaluate(el => el.blur()).catch(() => {})
    await page.waitForTimeout(50)
    verifiedDate = await readCurrentDateWidgetValue(activeFrame, target.dateWidget)
    if (verifiedDate !== reportDate) {
      throw new Error(`设置查询日期失败：目标 ${reportDate}，实际 ${verifiedDate || '空'}`)
    }
  }

  let sessionExpired = false
  let querySessionId = null
  const postClickReadRequests = new Set()
  const postClickEditorRequests = new Set()
  let readResolve = null
  const readDonePromise = new Promise(resolve => { readResolve = resolve })
  let editorDoneCount = 0
  let editorResolve = null
  const editorDonePromise = new Promise(resolve => { editorResolve = resolve })
  let matchedReadResponse = null

  const requestHandler = req => {
    try {
      const params = getReportViewParams(req)
      if (!params) return
      const op = params.get('op')
      const cmd = params.get('cmd')
      if (op === 'fr_write' && cmd === 'read_w_content') {
        postClickReadRequests.add(req)
      } else if (cmd === 'getEditorConfig') {
        postClickEditorRequests.add(req)
      }
    } catch {
      // ignore
    }
  }

  const responseHandler = response => {
    try {
      if (isSessionExpiredSignal({ status: response.status(), url: response.url() })) {
        sessionExpired = true
        readResolve(response)
        return
      }
      const req = response.request()
      if (postClickReadRequests.has(req)) {
        const params = getReportViewParams(req)
        querySessionId = extractSessionId(params, req.url())
        matchedReadResponse = response
        readResolve(response)
      } else if (postClickEditorRequests.has(req)) {
        editorDoneCount += 1
        if (editorDoneCount >= postClickEditorRequests.size) {
          editorResolve(true)
        }
      }
    } catch {
      // ignore
    }
  }

  page.on('request', requestHandler)
  page.on('response', responseHandler)
  try {
    await activeFrame.locator(target.queryButton).click({ timeout: timeoutMs })
    const refresh = await Promise.race([
      readDonePromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error(`等待报表查询响应超时（>${timeoutMs}ms）`)), timeoutMs)),
    ])
    if (sessionExpired || isSessionExpiredSignal({ status: refresh.status(), url: refresh.url() })) {
      return { ok: false, errorCode: 'SessionExpired', message: '内网会话已过期，请前往设置重新登录', sessionId: querySessionId }
    }
    if (!refresh.ok()) {
      throw new Error(`报表查询失败：HTTP ${refresh.status()}`)
    }
    await matchedReadResponse.finished()
    const bodyPreview = await matchedReadResponse.text().catch(() => '')
    if (isSessionExpiredSignal({ status: refresh.status(), url: refresh.url(), body: bodyPreview })) {
      return { ok: false, errorCode: 'SessionExpired', message: '内网会话已过期，请前往设置重新登录', sessionId: querySessionId }
    }
    const postCheck = await ensureActiveWriteFrame(page, activeFrame, target, timeoutMs)
    if (!postCheck.ok) {
      return { ok: false, errorCode: postCheck.errorCode, message: postCheck.message, sessionId: querySessionId, frame: null }
    }
    activeFrame = postCheck.frame
    if (postClickEditorRequests.size > 0 && editorDoneCount < postClickEditorRequests.size) {
      await Promise.race([
        editorDonePromise,
        new Promise(resolve => setTimeout(resolve, 3000)),
      ])
    } else if (postClickEditorRequests.size === 0) {
      await page.waitForTimeout(120)
      if (postClickEditorRequests.size > 0 && editorDoneCount < postClickEditorRequests.size) {
        await Promise.race([
          editorDonePromise,
          new Promise(resolve => setTimeout(resolve, 2500)),
        ])
      }
    }
    await waitForReportTableReady(activeFrame, fields, timeoutMs)
    return { ok: true, sessionId: querySessionId, frame: activeFrame }
  } finally {
    page.off('request', requestHandler)
    page.off('response', responseHandler)
  }
}

async function applyCellWriteTwoLevel(frame, cell, targetValue, format) {
  const isNumeric = format === 'integer' || format === 'number:2'
  const parsedNum = isNumeric && targetValue !== '' ? Number(targetValue) : NaN
  const typedValue = isNumeric && Number.isFinite(parsedNum) ? parsedNum : String(targetValue ?? '')

  const apiResult = await frame.evaluate(({ targetCell, value }) => {
    try {
      const g = typeof _g === 'function' ? _g() : null
      if (g && typeof g.setCellValue === 'function') {
        g.setCellValue(targetCell, null, value)
        const readBack = typeof g.getCellValue === 'function' ? g.getCellValue(targetCell) : null
        const td = document.querySelector(`td[id^="${targetCell}-"]`)
        const tdDirty = Boolean(
          td &&
          (td.classList.contains('dirty') ||
            td.classList.contains('fr-dirty') ||
            td.getAttribute('dirty') === 'true'),
        )
        return { usedApi: true, readBack, isDirty: tdDirty }
      }
    } catch {
      // fallback to DOM
    }
    return { usedApi: false, readBack: null, isDirty: false }
  }, { targetCell: cell, value: typedValue })

  const normalizedReadBack = normalizeCellValue(apiResult.readBack, format)
  if (apiResult.usedApi && normalizedReadBack === String(targetValue ?? '') && apiResult.isDirty) {
    return { cell, mode: 'api' }
  }

  // Fallback: locate cell DOM, click to activate FineReport inline <input>, fill & commit BEFORE submit
  const cellLocator = frame.locator(`td[id^="${cell}-"]`).first()
  if (!await cellLocator.count()) {
    throw new Error(`未找到单元格 ${cell}，无法写入内网值`)
  }
  await cellLocator.click({ timeout: 5000 })
  await cellLocator.dblclick({ timeout: 5000 }).catch(() => {})
  const activeInput = frame.locator('input:focus, textarea:focus').first()
  if (await activeInput.count()) {
    await activeInput.press('ControlOrMeta+a')
    await activeInput.fill(String(targetValue ?? ''))
    await activeInput.press('Enter')
    await activeInput.evaluate(el => el.blur()).catch(() => {})
  } else {
    await frame.page().keyboard.press('ControlOrMeta+a')
    await frame.page().keyboard.type(String(targetValue ?? ''))
    await frame.page().keyboard.press('Enter')
  }
  await frame.page().waitForTimeout(50)
  return { cell, mode: 'dom' }
}

function isBusinessReportViewRequest(params, rawUrl) {
  if (!params) return false
  const op = String(params.get('op') || '').toLowerCase()
  const cmd = String(params.get('cmd') || '').toLowerCase()
  if (op === 'emb' || op === 'resource' || op === 'toolbar_icon' || op === 'fr_attach' || op === 'fr_image' || op === 'js_log') {
    return false
  }
  const urlStr = String(rawUrl || '').split('?')[0].toLowerCase()
  if (/\.(css|js|png|gif|jpg|jpeg|svg|ico|woff2?|ttf|eot|map)$/i.test(urlStr)) {
    return false
  }
  return Boolean(cmd) || op.startsWith('fr_')
}

function isNoiseUiTip(text) {
  const normalized = String(text || '').replace(/\s+/g, ' ').trim()
  if (!normalized) return true
  return /^(处理中[\s.]*正在加载|正在加载[\s.]*|处理中[\s.]*|loading[\s.]*)$/i.test(normalized)
}

function filterUiTips(tips) {
  const seen = new Set()
  const result = []
  for (const raw of Array.isArray(tips) ? tips : []) {
    const cleaned = String(raw || '').replace(/\s+/g, ' ').trim()
    if (!cleaned || isNoiseUiTip(cleaned)) continue
    const clipped = cleaned.slice(0, 80)
    if (!seen.has(clipped)) {
      seen.add(clipped)
      result.push(clipped)
    }
  }
  return result
}

function shouldWriteDiagLog(cfg) {
  const envVal = String(process.env.PA_FINEREPORT_WRITE_DIAG || '').trim().toLowerCase()
  if (envVal === '1' || envVal === 'true') return true
  if (envVal === '0' || envVal === 'false') return false
  const authPath = cfg && cfg.authStatePath ? String(cfg.authStatePath) : ''
  return authPath.includes('ProductionAssistant-Development') || /[\\/]ProductionAssistant[\\/]Development[\\/]/i.test(authPath)
}

function getWriteDiagLogPath(cfg = config) {
  if (cfg && cfg.diagLogPath) return String(cfg.diagLogPath)
  const authPath = cfg && cfg.authStatePath ? String(cfg.authStatePath) : ''
  if (/[\\/]ProductionAssistant[\\/]Development[\\/]/i.test(authPath)) {
    return path.join(path.dirname(path.dirname(path.dirname(authPath))), 'logs', 'finereport-write-diag.jsonl')
  }
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
  return path.join(localAppData, 'ProductionAssistant-Development', 'logs', 'finereport-write-diag.jsonl')
}

function appendWriteDiagLog(record, cfg = config) {
  try {
    const logPath = getWriteDiagLogPath(cfg)
    fs.mkdirSync(path.dirname(logPath), { recursive: true })
    fs.appendFileSync(logPath, `${JSON.stringify(record)}\n`, 'utf8')
  } catch (error) {
    console.error('[finereport-write-diag] failed to write log:', error && error.message ? error.message : String(error))
  }
}

function extractDecodedReportXml(postData) {
  if (!postData) return { text: null, fullLength: 0 }
  let xml = ''
  try {
    xml = new URLSearchParams(postData).get('reportXML') || ''
  } catch {
    xml = ''
  }
  if (!xml && typeof postData === 'string' && postData.includes('<C ')) {
    xml = postData
  }
  if (!xml) return { text: null, fullLength: 0 }
  return { text: xml.slice(0, 4000), fullLength: xml.length }
}

async function inspectCellDomState(frame, cell) {
  try {
    return await frame.evaluate(targetCell => {
      const g = typeof _g === 'function' ? _g() : null
      const cellValue = g && typeof g.getCellValue === 'function' ? g.getCellValue(targetCell) : null
      const globalIsDirty = g && typeof g.isDirty === 'function' ? Boolean(g.isDirty()) : null
      const td = document.querySelector(`td[id^="${targetCell}-"]`)
      return {
        found: Boolean(td),
        id: td ? td.id : null,
        className: td ? td.className : null,
        dirtyAttr: td ? td.getAttribute('dirty') : null,
        globalIsDirty,
        cellValue,
        inspectError: null,
      }
    }, cell)
  } catch (error) {
    return {
      found: false,
      id: null,
      className: null,
      dirtyAttr: null,
      globalIsDirty: null,
      cellValue: null,
      inspectError: error && error.message ? error.message : String(error),
    }
  }
}

async function collectVisiblePopupTextsInContext(ctx) {
  try {
    const items = await ctx.evaluate(() => {
      const selector = '.fr-core-window, .fr-msg-toast, .x-dialog, .fr-message, .bi-toast, [role="dialog"], [role="alert"]'
      const nodes = Array.from(document.querySelectorAll(selector))
      const results = []
      for (const el of nodes) {
        const style = window.getComputedStyle(el)
        if (!style || style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') continue
        const rect = el.getBoundingClientRect()
        if (!rect || rect.width <= 0 || rect.height <= 0) continue
        const text = String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim()
        if (!text) continue
        results.push({
          className: typeof el.className === 'string' ? el.className : '',
          text: text.slice(0, 200),
        })
      }
      return results
    })
    return { items, error: null }
  } catch (error) {
    return { items: [], error: error && error.message ? error.message : String(error) }
  }
}

async function collectVisiblePopupTexts(frame, page) {
  const [frameRes, pageRes] = await Promise.all([
    frame ? collectVisiblePopupTextsInContext(frame) : Promise.resolve({ items: [], error: 'no-frame' }),
    page ? collectVisiblePopupTextsInContext(page) : Promise.resolve({ items: [], error: 'no-page' }),
  ])
  return {
    frame: frameRes.items,
    frameError: frameRes.error,
    page: pageRes.items,
    pageError: pageRes.error,
  }
}

function extractCookiesFromStorageState(storageStateOrPath) {
  try {
    let state = storageStateOrPath
    if (typeof state === 'string') {
      if (!state || !fs.existsSync(state)) return []
      state = JSON.parse(fs.readFileSync(state, 'utf8').replace(/^\uFEFF/, ''))
    }
    if (!state || typeof state !== 'object' || !Array.isArray(state.cookies)) {
      return []
    }
    return state.cookies.filter(
      c => c && typeof c === 'object' && typeof c.name === 'string' && c.name.length > 0 && (c.url || c.domain),
    )
  } catch {
    return []
  }
}

async function syncCookiesToPersistentContext(context, authStatePath) {
  const cookies = extractCookiesFromStorageState(authStatePath)
  if (cookies.length > 0 && context && typeof context.addCookies === 'function') {
    await context.addCookies(cookies).catch(err => {
      console.error('[finereport-write] addCookies warning:', err && err.message ? err.message : String(err))
    })
  }
  return cookies.length
}

function resolveWriteBrowserCacheDir(cfg) {
  if (cfg && cfg.browserCacheDir && String(cfg.browserCacheDir).trim()) {
    return String(cfg.browserCacheDir).trim()
  }
  if (cfg && cfg.authStatePath) {
    const authDir = path.dirname(String(cfg.authStatePath))
    const runtimeDir = path.dirname(authDir)
    if (path.basename(runtimeDir).toLowerCase() === 'runtime') {
      return path.join(runtimeDir, 'browser-cache', 'finereport-write')
    }
    return path.join(authDir, 'browser-cache', 'finereport-write')
  }
  return path.join(os.tmpdir(), 'pa-finereport-write-cache')
}

async function launchWritePersistentContext(cfg) {
  const chromium = getChromium()
  const userDataDir = resolveWriteBrowserCacheDir(cfg)
  fs.mkdirSync(userDataDir, { recursive: true })
  const launchOpts = {
    ...buildLaunchOptions(cfg.reportUrl),
    locale: 'zh-CN',
  }
  const context = await chromium.launchPersistentContext(userDataDir, launchOpts)
  await syncCookiesToPersistentContext(context, cfg.authStatePath)
  return context
}

function getContextPage(context) {
  const pages = typeof context.pages === 'function' ? context.pages() : []
  return pages.length > 0 ? pages[0] : context.newPage()
}

function shouldAbortWriteResourceRequest(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''))
    const pathname = u.pathname.toLowerCase()
    if (/\.(png|gif|jpg|jpeg|webp|ico|woff2?)$/i.test(pathname)) {
      return true
    }
    const op = String(u.searchParams.get('op') || '').toLowerCase()
    if (op === 'toolbar_icon' || op === 'get_openvideo_settings' || op === 'js_log') {
      return true
    }
    return false
  } catch {
    return false
  }
}

async function installWriteResourceRoute(page) {
  if (!page || typeof page.route !== 'function') return
  await page.route('**/*', route => {
    const url = route.request().url()
    if (shouldAbortWriteResourceRequest(url)) {
      return route.abort().catch(() => {})
    }
    return route.continue().catch(() => {})
  })
}

function sanitizeDirectReportUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim())
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    if (isSessionExpiredSignal({ url: u.toString() })) return null
    const lowerPath = u.pathname.toLowerCase()
    if (!lowerPath.includes('/view/report') && !lowerPath.includes('/decision/v10/entry/access/')) {
      return null
    }
    const stripKeys = new Set(['sessionid', '_', 'timestamp', 't'])
    for (const key of Array.from(u.searchParams.keys())) {
      if (stripKeys.has(key.toLowerCase())) {
        u.searchParams.delete(key)
      }
    }
    return u.toString()
  } catch {
    return null
  }
}

function buildDirectUrlCacheKey(reportUrl, target) {
  let origin = ''
  try {
    origin = new URL(String(reportUrl || '')).origin
  } catch {
    origin = String(reportUrl || '')
  }
  const entryId = target && target.entryId ? String(target.entryId).trim() : ''
  const reportPath = Array.isArray(target && target.reportPath) ? target.reportPath.join('/') : ''
  return `${origin}|${entryId}|${reportPath}`
}

function resolveDirectUrlCachePath(cfg) {
  if (cfg && cfg.directUrlCachePath && String(cfg.directUrlCachePath).trim()) {
    return String(cfg.directUrlCachePath).trim()
  }
  if (cfg && cfg.authStatePath) {
    const authDir = path.dirname(String(cfg.authStatePath))
    const runtimeDir = path.dirname(authDir)
    if (path.basename(runtimeDir).toLowerCase() === 'runtime') {
      return path.join(runtimeDir, 'cache', 'finereport-write-direct-url.json')
    }
  }
  return null
}

function readDirectUrlCache(cachePath, key) {
  try {
    if (!cachePath || !key || !fs.existsSync(cachePath)) return null
    const data = JSON.parse(fs.readFileSync(cachePath, 'utf8').replace(/^\uFEFF/, ''))
    const entry = data && typeof data === 'object' ? data[key] : null
    if (entry && typeof entry === 'object' && typeof entry.url === 'string') {
      return sanitizeDirectReportUrl(entry.url)
    }
    return typeof entry === 'string' ? sanitizeDirectReportUrl(entry) : null
  } catch {
    return null
  }
}

function writeDirectUrlCache(cachePath, key, url) {
  try {
    const clean = sanitizeDirectReportUrl(url)
    if (!cachePath || !key || !clean) return false
    let data = {}
    if (fs.existsSync(cachePath)) {
      try {
        const existing = JSON.parse(fs.readFileSync(cachePath, 'utf8').replace(/^\uFEFF/, ''))
        if (existing && typeof existing === 'object') data = existing
      } catch {
        data = {}
      }
    }
    data[key] = { url: clean, updatedAt: new Date().toISOString() }
    fs.mkdirSync(path.dirname(cachePath), { recursive: true })
    fs.writeFileSync(cachePath, JSON.stringify(data, null, 2), 'utf8')
    return true
  } catch {
    return false
  }
}

function clearDirectUrlCache(cachePath, key) {
  try {
    if (!cachePath || !key || !fs.existsSync(cachePath)) return false
    const data = JSON.parse(fs.readFileSync(cachePath, 'utf8').replace(/^\uFEFF/, ''))
    if (data && typeof data === 'object' && key in data) {
      delete data[key]
      fs.writeFileSync(cachePath, JSON.stringify(data, null, 2), 'utf8')
      return true
    }
    return false
  } catch {
    return false
  }
}

async function openWriteReportFrameWithDirectCache(page, context, target, cfg, timeoutMs) {
  const cachePath = resolveDirectUrlCachePath(cfg)
  const cacheKey = buildDirectUrlCacheKey(cfg.reportUrl, target)
  const cachedUrl = readDirectUrlCache(cachePath, cacheKey)

  if (cachedUrl) {
    let initialReadResolve = null
    const initialReadPromise = new Promise(resolve => { initialReadResolve = resolve })
    const initialReadHandler = response => {
      try {
        const params = getReportViewParams(response.request())
        if (params && params.get('op') === 'fr_write' && params.get('cmd') === 'read_w_content') {
          page.off('response', initialReadHandler)
          initialReadResolve(response)
        }
      } catch {
        // ignore
      }
    }
    page.on('response', initialReadHandler)
    try {
      await page.goto(cachedUrl, { waitUntil: 'domcontentloaded', timeout: Math.min(timeoutMs, 8000) })
      const accountCount = await page.getByRole('textbox', { name: '请输入账号' }).count().catch(() => 0)
      if (accountCount > 0 || isSessionExpiredSignal({ url: page.url() })) {
        clearDirectUrlCache(cachePath, cacheKey)
      } else {
        const shortWindow = Math.min(timeoutMs, 6000)
        const frame = await findTargetWriteFrame(page, target, shortWindow, { allowMainFrame: true })
        await waitForInitialReportLoad(page, frame, target, initialReadPromise, shortWindow)
        return { ok: true, frame, directUrlUsed: true }
      }
    } catch (error) {
      if (isNetworkError(error)) {
        return { ok: false, errorCode: 'NetworkUnreachable', message: '无法连接内网系统，请检查网络后重试' }
      }
      clearDirectUrlCache(cachePath, cacheKey)
    } finally {
      page.off('response', initialReadHandler)
    }
  }

  const authOutcome = await ensureWriteAuthenticated(page, context, timeoutMs, cfg)
  if (!authOutcome.ok) {
    return authOutcome
  }
  const frame = await openWriteReportFrame(page, target, timeoutMs)
  const frameUrl = frame && typeof frame.url === 'function' ? frame.url() : ''
  if (frameUrl) {
    writeDirectUrlCache(cachePath, cacheKey, frameUrl)
  }
  return { ok: true, frame, directUrlUsed: false }
}

async function readWriteCellsSnapshot(frame, fields) {
  const targetCells = (Array.isArray(fields) ? fields : []).map(f => f && f.cell).filter(Boolean)
  return frame.evaluate(cells => {
    const readCellRaw = cell => {
      try {
        const g = typeof _g === 'function' ? _g() : null
        if (g && typeof g.getCellValue === 'function') {
          const val = g.getCellValue(cell)
          if (val !== null && val !== undefined && String(val).trim() !== '') {
            return val
          }
          const td = document.querySelector(`td[id^="${cell}-"]`)
          if (td) {
            const text = String(td.innerText || td.textContent || '').replace(/\u00a0/g, ' ').trim()
            if (text !== '') return text
          }
          return val
        }
        const td = document.querySelector(`td[id^="${cell}-"]`)
        return td ? String(td.innerText || td.textContent || '').replace(/\u00a0/g, ' ').trim() : null
      } catch {
        return null
      }
    }

    const g = typeof _g === 'function' ? _g() : null
    const globalIsDirty = g && typeof g.isDirty === 'function' ? Boolean(g.isDirty()) : null
    const cellStates = {}
    for (const cell of cells) {
      const td = document.querySelector(`td[id^="${cell}-"]`)
      if (!td) {
        cellStates[cell] = { found: false, readonly: false, id: null, className: null, dirtyAttr: null, value: null }
        continue
      }
      const cls = String(td.className || '')
      const readonlyAttr = td.getAttribute('readonly')
      const disabledAttr = td.getAttribute('disabled')
      const ariaReadonly = td.getAttribute('aria-readonly')
      const isReadonly =
        /\b(readonly|fr-readonly|x-readonly|cell-readonly)\b/i.test(cls) ||
        readonlyAttr === 'true' ||
        readonlyAttr === 'readonly' ||
        disabledAttr === 'true' ||
        disabledAttr === 'disabled' ||
        ariaReadonly === 'true'
      cellStates[cell] = {
        found: true,
        readonly: isReadonly,
        id: td.id || null,
        className: cls,
        dirtyAttr: td.getAttribute('dirty'),
        value: readCellRaw(cell),
      }
    }

    return {
      anchorK1: readCellRaw('K1'),
      summaryA4: readCellRaw('A4'),
      globalIsDirty,
      cells: cellStates,
    }
  }, targetCells)
}

function planCellWrites(snapshot, fields, skipIfUnchanged = true) {
  const list = Array.isArray(fields) ? fields : []
  const cellsMap = (snapshot && snapshot.cells) || {}
  const globalIsDirty = snapshot ? snapshot.globalIsDirty : null
  const cellsToWrite = []
  const skippedCells = []
  const diagCells = []

  for (const field of list) {
    const targetNorm = normalizeCellValue(field.value, field.format)
    const state = cellsMap[field.cell] || { found: false, readonly: false, id: null, className: null, dirtyAttr: null, value: null }
    const beforeRaw = state.value
    const beforeNorm = normalizeCellValue(beforeRaw, field.format)
    const beforeDom = {
      found: Boolean(state.found),
      id: state.id || null,
      className: state.className || null,
      dirtyAttr: state.dirtyAttr || null,
      globalIsDirty,
      cellValue: beforeRaw,
      inspectError: null,
    }

    if (!targetNorm) {
      if (field.onEmpty === 'fail') {
        diagCells.push({
          cell: field.cell,
          label: field.label || field.cell,
          format: field.format || null,
          beforeRaw: null,
          beforeNorm: null,
          targetValue: targetNorm,
          mode: 'fail-missing',
          afterReadBack: null,
          afterReadBackNorm: null,
          beforeDom: null,
          afterDom: null,
        })
        return {
          ok: false,
          errorCode: 'MissingRequiredField',
          message: `缺少必填同步字段「${field.label || field.cell}」，已取消同步`,
          cellsToWrite: [],
          skippedCells: [],
          diagCells,
        }
      }
      if (field.onEmpty === 'keep') {
        diagCells.push({
          cell: field.cell,
          label: field.label || field.cell,
          format: field.format || null,
          beforeRaw,
          beforeNorm,
          targetValue: targetNorm,
          mode: 'skip',
          afterReadBack: beforeRaw,
          afterReadBackNorm: beforeNorm,
          beforeDom,
          afterDom: beforeDom,
        })
        skippedCells.push(field.cell)
        continue
      }
    }

    if (skipIfUnchanged && beforeNorm === targetNorm) {
      diagCells.push({
        cell: field.cell,
        label: field.label || field.cell,
        format: field.format || null,
        beforeRaw,
        beforeNorm,
        targetValue: targetNorm,
        mode: 'skip',
        afterReadBack: beforeRaw,
        afterReadBackNorm: beforeNorm,
        beforeDom,
        afterDom: beforeDom,
      })
      skippedCells.push(field.cell)
      continue
    }

    const diagEntry = {
      cell: field.cell,
      label: field.label || field.cell,
      format: field.format || null,
      beforeRaw,
      beforeNorm,
      targetValue: targetNorm,
      mode: null,
      afterReadBack: null,
      afterReadBackNorm: null,
      beforeDom,
      afterDom: null,
    }
    diagCells.push(diagEntry)
    cellsToWrite.push({
      cell: field.cell,
      label: field.label || field.cell,
      targetValue: targetNorm,
      format: field.format,
      diagEntry,
    })
  }

  return { ok: true, cellsToWrite, skippedCells, diagCells }
}

function classifyBatchWriteResults(cellsToWrite, apiResults) {
  const apiSucceeded = []
  const fallbackCells = []
  const resultsMap = apiResults && typeof apiResults === 'object' ? apiResults : {}

  for (const item of Array.isArray(cellsToWrite) ? cellsToWrite : []) {
    const res = resultsMap[item.cell] || { usedApi: false, readBack: null, isDirty: false, afterDom: null }
    const normalizedReadBack = normalizeCellValue(res.readBack, item.format)
    if (res.usedApi && normalizedReadBack === String(item.targetValue ?? '') && res.isDirty) {
      apiSucceeded.push({ item, afterDom: res.afterDom || null })
    } else {
      fallbackCells.push(item)
    }
  }

  return { apiSucceeded, fallbackCells }
}

async function applyCellsWriteBatch(frame, cellsToWrite) {
  const items = (Array.isArray(cellsToWrite) ? cellsToWrite : []).map(item => {
    const isNumeric = item.format === 'integer' || item.format === 'number:2'
    const parsedNum = isNumeric && item.targetValue !== '' ? Number(item.targetValue) : NaN
    const typedValue = isNumeric && Number.isFinite(parsedNum) ? parsedNum : String(item.targetValue ?? '')
    return { cell: item.cell, value: typedValue }
  })

  return frame.evaluate(entries => {
    const results = {}
    const g = typeof _g === 'function' ? _g() : null
    const canApi = Boolean(g && typeof g.setCellValue === 'function')
    for (const entry of entries) {
      let usedApi = false
      let readBack = null
      let isDirty = false
      if (canApi) {
        try {
          g.setCellValue(entry.cell, null, entry.value)
          usedApi = true
          readBack = typeof g.getCellValue === 'function' ? g.getCellValue(entry.cell) : null
          const td = document.querySelector(`td[id^="${entry.cell}-"]`)
          isDirty = Boolean(
            td &&
            (td.classList.contains('dirty') ||
              td.classList.contains('fr-dirty') ||
              td.getAttribute('dirty') === 'true'),
          )
        } catch {
          usedApi = false
        }
      }
      const td = document.querySelector(`td[id^="${entry.cell}-"]`)
      results[entry.cell] = {
        usedApi,
        readBack,
        isDirty,
        afterDom: {
          found: Boolean(td),
          id: td ? td.id : null,
          className: td ? td.className : null,
          dirtyAttr: td ? td.getAttribute('dirty') : null,
          globalIsDirty: g && typeof g.isDirty === 'function' ? Boolean(g.isDirty()) : null,
          cellValue: readBack,
          inspectError: null,
        },
      }
    }
    return results
  }, items)
}

async function applyCellDomFallback(frame, cell, targetValue) {
  const cellLocator = frame.locator(`td[id^="${cell}-"]`).first()
  if (!await cellLocator.count()) {
    throw new Error(`未找到单元格 ${cell}，无法写入内网值`)
  }
  await cellLocator.click({ timeout: 5000 })
  await cellLocator.dblclick({ timeout: 5000 }).catch(() => {})
  const activeInput = frame.locator('input:focus, textarea:focus').first()
  if (await activeInput.count()) {
    await activeInput.press('ControlOrMeta+a')
    await activeInput.fill(String(targetValue ?? ''))
    await activeInput.press('Enter')
    await activeInput.evaluate(el => el.blur()).catch(() => {})
  } else {
    await frame.page().keyboard.press('ControlOrMeta+a')
    await frame.page().keyboard.type(String(targetValue ?? ''))
    await frame.page().keyboard.press('Enter')
  }
  await frame.page().waitForTimeout(50)
  return { cell, mode: 'dom' }
}

async function readCellsValuesBatch(frame, cells) {
  const list = Array.isArray(cells) ? cells.filter(Boolean) : []
  return frame.evaluate(targetCells => {
    const values = {}
    const g = typeof _g === 'function' ? _g() : null
    for (const targetCell of targetCells) {
      try {
        if (g && typeof g.getCellValue === 'function') {
          const val = g.getCellValue(targetCell)
          if (val !== null && val !== undefined && String(val).trim() !== '') {
            values[targetCell] = val
            continue
          }
          const td = document.querySelector(`td[id^="${targetCell}-"]`)
          if (td) {
            const text = String(td.innerText || td.textContent || '').replace(/\u00a0/g, ' ').trim()
            if (text !== '') {
              values[targetCell] = text
              continue
            }
          }
          values[targetCell] = val
        } else {
          const td = document.querySelector(`td[id^="${targetCell}-"]`)
          values[targetCell] = td ? String(td.innerText || td.textContent || '').replace(/\u00a0/g, ' ').trim() : null
        }
      } catch {
        values[targetCell] = null
      }
    }
    return values
  }, list)
}

function createWriteTimingsTracker({ workerReused = false, directUrlUsed = false } = {}) {
  const timings = {
    workerReused: Boolean(workerReused),
    directUrlUsed: Boolean(directUrlUsed),
    launchMs: 0,
    authAndNavMs: 0,
    queryMs: 0,
    readDiffMs: 0,
    writeMs: 0,
    submitMs: 0,
    readbackMs: 0,
    totalMs: 0,
  }
  return {
    mark(key, ms) {
      if (key in timings && typeof timings[key] === 'number') {
        timings[key] = Math.max(0, Math.round(Number(ms) || 0))
      }
    },
    setDirectUrlUsed(val) {
      timings.directUrlUsed = Boolean(val)
    },
    finalize() {
      return { ...timings }
    },
  }
}

function parseWorkerCommandLine(line) {
  const raw = String(line || '').trim()
  if (!raw) return null
  const msg = JSON.parse(raw)
  if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
    throw new Error('无效的 Worker 指令格式')
  }
  return {
    type: msg.type,
    requestId: msg.requestId ? String(msg.requestId) : null,
    payload: msg.payload && typeof msg.payload === 'object' ? msg.payload : {},
  }
}

function formatWorkerMessage(type, requestId, extra = {}) {
  const obj = { type, ...extra }
  if (requestId) obj.requestId = requestId
  return JSON.stringify(obj)
}

async function closeWorkerSession(workerSession) {
  if (!workerSession) return
  const ctx = workerSession.context
  workerSession.context = null
  workerSession.page = null
  workerSession.frame = null
  if (ctx) {
    await ctx.close().catch(() => {})
  }
}

async function executeWriteTask(taskConfig, workerSession, hooks = {}) {
  const timeoutMs = Math.max(15, Number(taskConfig.queryTimeoutSeconds) || 30) * 1000
  const target = taskConfig.target || {}
  const fields = Array.isArray(taskConfig.fields) ? taskConfig.fields : []
  const skipIfUnchanged = taskConfig.skipIfUnchanged !== false
  const requestId = hooks.requestId || null
  const workerReused = Boolean(workerSession && workerSession.context && workerSession.page && !workerSession.page.isClosed())
  const timings = createWriteTimingsTracker({ workerReused, directUrlUsed: false })
  const totalStart = Date.now()

  const diag = {
    timestamp: new Date().toISOString(),
    reportDate: taskConfig.reportDate || null,
    outcome: null,
    errorCode: null,
    message: '',
    summaryA4: null,
    timingsMs: null,
    stateFlags: {
      verifyDone: false,
      submitConfirmed: false,
      clearStashDone: false,
      verifyFailedMsg: null,
      sessionExpiredOnSubmit: false,
    },
    cells: [],
    reportViewTraffic: [],
    capturedDialogs: [],
    querySessionIds: [],
    popupsAfterClearStash: null,
    popupsOnTimeout: null,
    readback: {
      executed: false,
      reQueryOk: null,
      cells: [],
      mismatches: [],
    },
  }
  const recordAndEmit = result => {
    diag.outcome = result.outcome || (result.ok ? 'synced' : 'failed')
    diag.errorCode = result.errorCode || null
    diag.message = result.message || ''
    timings.mark('totalMs', Date.now() - totalStart)
    const finalized = timings.finalize()
    diag.timingsMs = finalized
    emitWriteResult({ ...result, timingsMs: finalized }, requestId)
  }

  let verifyDone = false
  let verifyFailedMsg = null
  let submitConfirmed = false
  let clearStashDone = false
  let sessionExpiredOnSubmit = false
  let diagPhase = 'open-or-query'
  const diagPendingTasks = []
  let context = null
  let page = null

  const diagResponseHandler = response => {
    try {
      const req = response.request()
      const params = getReportViewParams(req)
      if (!isBusinessReportViewRequest(params, req.url())) return
      const postData = typeof req.postData === 'function' ? req.postData() : ''
      const xmlInfo = extractDecodedReportXml(postData)
      const entry = {
        timestamp: new Date().toISOString(),
        phase: diagPhase,
        url: req.url(),
        method: req.method(),
        op: params.get('op'),
        cmd: params.get('cmd'),
        reportXML: xmlInfo.text,
        reportXMLLength: xmlInfo.fullLength,
        status: response.status(),
        ok: response.ok(),
        body: null,
        bodyLength: 0,
        bodyReadError: null,
      }
      diag.reportViewTraffic.push(entry)
      const task = response.text().then(
        text => {
          const raw = text == null ? '' : String(text)
          entry.bodyLength = raw.length
          entry.body = raw.slice(0, 2000)
        },
        err => {
          entry.body = null
          entry.bodyReadError = err && err.message ? err.message : String(err)
        },
      )
      diagPendingTasks.push(task)
    } catch (error) {
      diag.reportViewTraffic.push({
        timestamp: new Date().toISOString(),
        phase: diagPhase,
        listenerError: error && error.message ? error.message : String(error),
      })
    }
  }

  const diagRequestFailedHandler = req => {
    try {
      const params = getReportViewParams(req)
      if (!isBusinessReportViewRequest(params, req.url())) return
      const postData = typeof req.postData === 'function' ? req.postData() : ''
      const xmlInfo = extractDecodedReportXml(postData)
      const failure = typeof req.failure === 'function' ? req.failure() : null
      diag.reportViewTraffic.push({
        timestamp: new Date().toISOString(),
        phase: diagPhase,
        url: req.url(),
        method: req.method(),
        op: params.get('op'),
        cmd: params.get('cmd'),
        reportXML: xmlInfo.text,
        reportXMLLength: xmlInfo.fullLength,
        status: null,
        ok: false,
        body: null,
        bodyLength: 0,
        bodyReadError: failure && failure.errorText ? failure.errorText : 'requestfailed',
      })
    } catch {
      // ignore
    }
  }

  try {
    if (workerReused) {
      context = workerSession.context
      page = workerSession.page
    } else {
      const launchStart = Date.now()
      context = await launchWritePersistentContext(taskConfig)
      page = await getContextPage(context)
      await installWriteResourceRoute(page)
      timings.mark('launchMs', Date.now() - launchStart)
      if (workerSession) {
        workerSession.context = context
        workerSession.page = page
        workerSession.frame = null
      }
    }

    page.on('response', diagResponseHandler)
    page.on('requestfailed', diagRequestFailedHandler)

    // Step 1 & 2: Session reuse, direct URL or 3-level menu navigation
    const navStart = Date.now()
    let frame = null
    let directUrlUsed = false

    if (workerReused && workerSession.frame) {
      try {
        const reusedCheck = await ensureActiveWriteFrame(page, workerSession.frame, target, Math.min(timeoutMs, 5000))
        if (reusedCheck.ok) {
          frame = reusedCheck.frame
        } else if (reusedCheck.errorCode === 'SessionExpired') {
          timings.mark('authAndNavMs', Date.now() - navStart)
          if (workerSession) await closeWorkerSession(workerSession)
          recordAndEmit({ ok: false, outcome: 'failed', errorCode: reusedCheck.errorCode, message: reusedCheck.message })
          return
        }
      } catch {
        frame = null
      }
    }

    if (!frame) {
      const navOutcome = await openWriteReportFrameWithDirectCache(page, context, target, taskConfig, timeoutMs)
      if (!navOutcome.ok) {
        timings.mark('authAndNavMs', Date.now() - navStart)
        if (navOutcome.errorCode === 'SessionExpired' && workerSession) {
          await closeWorkerSession(workerSession)
        }
        recordAndEmit({ ok: false, outcome: 'failed', errorCode: navOutcome.errorCode, message: navOutcome.message })
        return
      }
      frame = navOutcome.frame
      directUrlUsed = Boolean(navOutcome.directUrlUsed)
      timings.setDirectUrlUsed(directUrlUsed)
      if (workerSession) workerSession.frame = frame
    }
    timings.mark('authAndNavMs', Date.now() - navStart)

    // Query date
    const queryStart = Date.now()
    let queryOutcome = await queryWriteReportDate(page, frame, target, taskConfig.reportDate, timeoutMs, fields)
    if (queryOutcome.sessionId) diag.querySessionIds.push({ phase: 'initial-query', sessionId: queryOutcome.sessionId })
    if (!queryOutcome.ok) {
      timings.mark('queryMs', Date.now() - queryStart)
      if (queryOutcome.errorCode === 'SessionExpired' && workerSession) {
        await closeWorkerSession(workerSession)
      }
      recordAndEmit({ ok: false, outcome: 'failed', errorCode: queryOutcome.errorCode, message: queryOutcome.message })
      return
    }
    frame = queryOutcome.frame || frame
    const frameCheckStep3 = await ensureActiveWriteFrame(page, frame, target, timeoutMs)
    if (!frameCheckStep3.ok) {
      timings.mark('queryMs', Date.now() - queryStart)
      if (frameCheckStep3.errorCode === 'SessionExpired' && workerSession) {
        await closeWorkerSession(workerSession)
      }
      recordAndEmit({ ok: false, outcome: 'failed', errorCode: frameCheckStep3.errorCode, message: frameCheckStep3.message })
      return
    }
    frame = frameCheckStep3.frame
    if (workerSession) workerSession.frame = frame
    timings.mark('queryMs', Date.now() - queryStart)

    // Step 3: Single-IPC snapshot for anchor + 5 cells + A4 summary, then diff
    const readDiffStart = Date.now()
    let snapshot = await readWriteCellsSnapshot(frame, fields)
    let anchorCheck = evaluateTemplateAnchorResult(snapshot, fields)
    if (!anchorCheck.ok && anchorCheck.errorCode === 'TemplateAnchorMismatch' && directUrlUsed) {
      clearDirectUrlCache(resolveDirectUrlCachePath(taskConfig), buildDirectUrlCacheKey(taskConfig.reportUrl, target))
      directUrlUsed = false
      timings.setDirectUrlUsed(false)
      const fallbackAuth = await ensureWriteAuthenticated(page, context, timeoutMs, taskConfig)
      if (!fallbackAuth.ok) {
        timings.mark('readDiffMs', Date.now() - readDiffStart)
        if (fallbackAuth.errorCode === 'SessionExpired' && workerSession) await closeWorkerSession(workerSession)
        recordAndEmit({ ok: false, outcome: 'failed', errorCode: fallbackAuth.errorCode, message: fallbackAuth.message })
        return
      }
      frame = await openWriteReportFrame(page, target, timeoutMs)
      const frameUrl = frame && typeof frame.url === 'function' ? frame.url() : ''
      if (frameUrl) writeDirectUrlCache(resolveDirectUrlCachePath(taskConfig), buildDirectUrlCacheKey(taskConfig.reportUrl, target), frameUrl)
      queryOutcome = await queryWriteReportDate(page, frame, target, taskConfig.reportDate, timeoutMs, fields)
      if (!queryOutcome.ok) {
        timings.mark('readDiffMs', Date.now() - readDiffStart)
        if (queryOutcome.errorCode === 'SessionExpired' && workerSession) await closeWorkerSession(workerSession)
        recordAndEmit({ ok: false, outcome: 'failed', errorCode: queryOutcome.errorCode, message: queryOutcome.message })
        return
      }
      frame = queryOutcome.frame || frame
      if (workerSession) workerSession.frame = frame
      snapshot = await readWriteCellsSnapshot(frame, fields)
      anchorCheck = evaluateTemplateAnchorResult(snapshot, fields)
    }

    if (!anchorCheck.ok) {
      timings.mark('readDiffMs', Date.now() - readDiffStart)
      recordAndEmit({ ok: false, outcome: 'failed', errorCode: anchorCheck.errorCode, message: anchorCheck.message })
      return
    }

    diag.summaryA4 = snapshot.summaryA4 || null
    const plan = planCellWrites(snapshot, fields, skipIfUnchanged)
    diag.cells = plan.diagCells
    timings.mark('readDiffMs', Date.now() - readDiffStart)

    if (!plan.ok) {
      recordAndEmit({ ok: false, outcome: 'failed', errorCode: plan.errorCode, message: plan.message })
      return
    }

    if (plan.cellsToWrite.length === 0) {
      recordAndEmit({
        ok: true,
        outcome: 'synced',
        unchanged: true,
        updatedCells: [],
        skippedCells: plan.skippedCells,
      })
      return
    }

    // Batch API write + selective DOM fallback
    diagPhase = 'cell-write'
    const writeStart = Date.now()
    const cellWriteModes = []
    const batchResults = await applyCellsWriteBatch(frame, plan.cellsToWrite)
    const { apiSucceeded, fallbackCells } = classifyBatchWriteResults(plan.cellsToWrite, batchResults)

    for (const { item, afterDom } of apiSucceeded) {
      item.diagEntry.mode = 'api'
      item.diagEntry.afterDom = afterDom
      item.diagEntry.afterReadBack = afterDom ? afterDom.cellValue : null
      item.diagEntry.afterReadBackNorm = normalizeCellValue(afterDom ? afterDom.cellValue : null, item.format)
      cellWriteModes.push(`${item.cell}:api`)
    }

    for (const item of fallbackCells) {
      const res = await applyCellDomFallback(frame, item.cell, item.targetValue)
      const afterDom = await inspectCellDomState(frame, item.cell)
      item.diagEntry.mode = res.mode
      item.diagEntry.afterDom = afterDom
      item.diagEntry.afterReadBack = afterDom.cellValue
      item.diagEntry.afterReadBackNorm = normalizeCellValue(afterDom.cellValue, item.format)
      cellWriteModes.push(`${res.cell}:${res.mode}`)
    }
    timings.mark('writeMs', Date.now() - writeStart)

    // Step 4: Attach listeners BEFORE clicking submit; signal submitting stage
    const frameCheckStep4 = await ensureActiveWriteFrame(page, frame, target, timeoutMs)
    if (!frameCheckStep4.ok) {
      if (frameCheckStep4.errorCode === 'SessionExpired' && workerSession) await closeWorkerSession(workerSession)
      recordAndEmit({ ok: false, outcome: 'failed', errorCode: frameCheckStep4.errorCode, message: frameCheckStep4.message })
      return
    }
    frame = frameCheckStep4.frame
    if (workerSession) workerSession.frame = frame

    diagPhase = 'submit'
    const submitStart = Date.now()
    const observedCmds = []
    const dirtyCoords = new Set()
    const capturedDialogs = []
    let submitResolve
    const submitDonePromise = new Promise(resolve => { submitResolve = resolve })

    const tryResolveSubmit = () => {
      if (sessionExpiredOnSubmit || verifyFailedMsg || (verifyDone && submitConfirmed && clearStashDone)) {
        submitResolve()
      }
    }

    const dialogHandler = async dialog => {
      try {
        const msg = String(dialog.message() || '').trim()
        if (msg) {
          capturedDialogs.push(msg.slice(0, 80))
          diag.capturedDialogs.push(msg.slice(0, 200))
        }
        await dialog.accept().catch(() => dialog.dismiss().catch(() => {}))
      } catch {
        // ignore
      }
    }

    const responseHandler = async response => {
      try {
        if (response.status() === 401 || (response.url() || '').toLowerCase().includes('/login')) {
          sessionExpiredOnSubmit = true
          tryResolveSubmit()
          return
        }
        const req = response.request()
        const params = getReportViewParams(req)
        if (!params) return
        const cmd = params.get('cmd')
        if (!cmd) return
        observedCmds.push(cmd)

        const postData = typeof req.postData === 'function' ? req.postData() : ''
        for (const coord of extractReportXmlCoords(postData)) {
          dirtyCoords.add(coord)
        }

        if (cmd === 'write_verify') {
          const text = await response.text().catch(() => '')
          const info = parseFineReportInfo(text, 'fr_verifyinfo')
          if (info.success === false) {
            verifyFailedMsg = info.message || '内网数据校验未通过'
          }
          verifyDone = true
          tryResolveSubmit()
        } else if (cmd === 'submit_w_report') {
          const text = await response.text().catch(() => '')
          let isJson = false
          try {
            JSON.parse(String(text || '').trim())
            isJson = true
          } catch {
            isJson = false
          }
          if (isJson) {
            const info = parseFineReportInfo(text, 'fr_submitinfo')
            if (info.success === true) {
              submitConfirmed = true
            } else if (info.success === false) {
              verifyFailedMsg = info.message || '内网提交返回失败'
            }
          } else if (response.ok()) {
            submitConfirmed = true
          }
          tryResolveSubmit()
        } else if (cmd === 'clearstash') {
          clearStashDone = true
          tryResolveSubmit()
          diagPendingTasks.push(
            collectVisiblePopupTexts(frame, page).then(popups => {
              diag.popupsAfterClearStash = popups
            }),
          )
        }
      } catch {
        // ignore listener parse error
      }
    }

    if (typeof hooks.emitStage === 'function') {
      hooks.emitStage('submitting')
    }

    page.on('dialog', dialogHandler)
    page.on('response', responseHandler)
    try {
      await frame.locator(target.submitButton).click({ timeout: timeoutMs })
      await Promise.race([
        submitDonePromise,
        new Promise(resolve => setTimeout(resolve, timeoutMs)),
      ])
    } finally {
      page.off('response', responseHandler)
      page.off('dialog', dialogHandler)
    }
    timings.mark('submitMs', Date.now() - submitStart)
    diagPhase = 'post-submit'

    if (sessionExpiredOnSubmit) {
      if (workerSession) await closeWorkerSession(workerSession)
      recordAndEmit({ ok: false, outcome: 'failed', errorCode: 'SessionExpired', message: '内网会话已过期，请前往设置重新登录' })
      return
    }
    if (verifyFailedMsg) {
      recordAndEmit({ ok: false, outcome: 'failed', errorCode: 'WriteVerifyFailed', message: verifyFailedMsg })
      return
    }
    if (!verifyDone || !submitConfirmed || !clearStashDone) {
      diag.popupsOnTimeout = await collectVisiblePopupTexts(frame, page)
      const uiTips = [
        ...(diag.popupsOnTimeout.frame || []).map(item => item.text),
        ...(diag.popupsOnTimeout.page || []).map(item => item.text),
      ]
      const allTips = filterUiTips([...capturedDialogs, ...uiTips])
      const diagSummary = {
        observedCmds,
        dirtyCoords: Array.from(dirtyCoords),
        cellWriteModes,
        verifyDone,
        submitConfirmed,
        clearStashDone,
        tips: allTips,
      }
      console.error('[finereport-write-diag]', JSON.stringify(diagSummary))

      const parts = [
        `捕获指令: ${observedCmds.length ? observedCmds.join('→') : '无'}`,
        `标脏坐标: ${dirtyCoords.size ? Array.from(dirtyCoords).join(',') : '无'}`,
        `写入方式: ${cellWriteModes.join(',')}`,
      ]
      if (allTips.length) parts.push(`页面提示: ${allTips.join('；')}`)

      recordAndEmit({
        ok: false,
        outcome: 'uncertain',
        errorCode: 'SubmitReceiptUnknown',
        message: `提交未收到完整回执，请到内网核对（${parts.join(' | ')}）`,
      })
      return
    }

    // Step 5: Second query & single-IPC batch readback confirmation
    diagPhase = 'readback'
    diag.readback.executed = true
    const readbackStart = Date.now()
    const frameCheckStep5 = await ensureActiveWriteFrame(page, frame, target, timeoutMs)
    if (!frameCheckStep5.ok) {
      timings.mark('readbackMs', Date.now() - readbackStart)
      recordAndEmit({
        ok: false,
        outcome: 'uncertain',
        errorCode: 'ReadbackSessionExpired',
        message: '提交已完成但刷新回读时会话过期，请到内网核对',
      })
      return
    }
    frame = frameCheckStep5.frame
    const reQueryOutcome = await queryWriteReportDate(page, frame, target, taskConfig.reportDate, timeoutMs, fields)
    if (reQueryOutcome.sessionId) diag.querySessionIds.push({ phase: 'readback-query', sessionId: reQueryOutcome.sessionId })
    diag.readback.reQueryOk = reQueryOutcome.ok
    if (!reQueryOutcome.ok) {
      timings.mark('readbackMs', Date.now() - readbackStart)
      recordAndEmit({
        ok: false,
        outcome: 'uncertain',
        errorCode: 'ReadbackSessionExpired',
        message: '提交已完成但刷新回读时会话过期，请到内网核对',
      })
      return
    }
    frame = reQueryOutcome.frame || frame
    if (workerSession) workerSession.frame = frame

    const readbackValues = await readCellsValuesBatch(frame, plan.cellsToWrite.map(c => c.cell))
    const mismatches = []
    for (const item of plan.cellsToWrite) {
      const actualRaw = readbackValues[item.cell]
      const actualNorm = normalizeCellValue(actualRaw, item.format)
      const matched = actualNorm === item.targetValue
      diag.readback.cells.push({
        cell: item.cell,
        label: item.label,
        expected: item.targetValue,
        actualRaw,
        actualNorm,
        matched,
      })
      if (!matched) {
        mismatches.push({
          cell: item.cell,
          label: item.label,
          expected: item.targetValue,
          actual: actualNorm,
        })
      }
    }
    diag.readback.mismatches = mismatches
    timings.mark('readbackMs', Date.now() - readbackStart)

    if (mismatches.length > 0) {
      recordAndEmit({
        ok: false,
        outcome: 'uncertain',
        errorCode: 'ReadbackMismatch',
        message: '提交后刷新回读与预期不一致，请到内网核对',
        mismatches,
      })
      return
    }

    recordAndEmit({
      ok: true,
      outcome: 'synced',
      unchanged: false,
      updatedCells: plan.cellsToWrite.map(c => c.cell),
      skippedCells: plan.skippedCells,
    })
  } catch (error) {
    if (isNetworkError(error)) {
      recordAndEmit({ ok: false, outcome: 'failed', errorCode: 'NetworkUnreachable', message: '无法连接内网系统，请检查网络后重试' })
      return
    }
    diag.outcome = 'error'
    diag.errorCode = 'UnhandledException'
    diag.message = String(error && error.message ? error.message : error)
    if (workerSession) {
      await closeWorkerSession(workerSession)
      recordAndEmit({ ok: false, outcome: 'failed', errorCode: 'RunnerError', message: diag.message })
      return
    }
    throw error
  } finally {
    if (page) {
      page.off('response', diagResponseHandler)
      page.off('requestfailed', diagRequestFailedHandler)
    }
    await Promise.race([
      Promise.allSettled(diagPendingTasks),
      new Promise(resolve => setTimeout(resolve, 3000)),
    ])
    diag.stateFlags = {
      verifyDone,
      submitConfirmed,
      clearStashDone,
      verifyFailedMsg,
      sessionExpiredOnSubmit,
    }
    if (!diag.timingsMs) {
      timings.mark('totalMs', Date.now() - totalStart)
      diag.timingsMs = timings.finalize()
    }
    if (shouldWriteDiagLog(taskConfig)) {
      appendWriteDiagLog(diag, taskConfig)
    }
    if (!workerSession && context) {
      await context.close().catch(() => {})
    }
  }
}

async function writeRow() {
  await executeWriteTask(config, null, {})
}

async function runWriteWorker() {
  const workerSession = { context: null, page: null, frame: null }
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
  let queue = Promise.resolve()
  let shuttingDown = false

  const handleCommand = async rawLine => {
    let cmd
    try {
      cmd = parseWorkerCommandLine(rawLine)
    } catch (error) {
      console.error('[finereport-write-worker] parse error:', error && error.message ? error.message : String(error))
      return
    }
    if (!cmd) return

    if (cmd.type === 'shutdown') {
      shuttingDown = true
      await closeWorkerSession(workerSession)
      process.stdout.write(`${formatWorkerMessage('shutdown_ack', cmd.requestId)}\n`)
      rl.close()
      return
    }

    if (cmd.type === 'write') {
      const taskConfig = cmd.payload || {}
      config = taskConfig
      await executeWriteTask(taskConfig, workerSession, {
        requestId: cmd.requestId,
        emitStage: stage => emitWorkerStage(cmd.requestId, stage),
      })
    }
  }

  rl.on('line', line => {
    if (shuttingDown) return
    queue = queue.then(() => handleCommand(line)).catch(err => {
      console.error('[finereport-write-worker] command error:', err && err.message ? err.message : String(err))
    })
  })

  await new Promise(resolve => {
    rl.once('close', () => {
      queue.finally(async () => {
        await closeWorkerSession(workerSession)
        resolve()
      })
    })
  })
}

module.exports = {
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
}

if (require.main === module) {
  if (process.argv.includes('--write-worker')) {
    runWriteWorker().catch(error => { console.error(error.message); process.exitCode = 1 })
  } else {
    config = JSON.parse(fs.readFileSync(0, 'utf8').replace(/^\uFEFF/, ''))
    const run = config.mode === 'auth'
      ? authenticate()
      : config.mode === 'write'
        ? writeRow()
        : collect()

    run.catch(error => { console.error(error.message); process.exitCode = 1 })
  }
}
