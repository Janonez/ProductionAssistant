const { chromium } = require('playwright')
const fs = require('fs')
const path = require('path')

const config = JSON.parse(fs.readFileSync(0, 'utf8').replace(/^\uFEFF/, ''))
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
  const str = raw == null ? '' : String(raw).trim()
  if (format === 'integer') {
    if (!str) return ''
    const num = Number(str)
    return Number.isFinite(num) ? String(Math.round(num)) : str
  }
  if (format === 'number:2') {
    if (!str) return ''
    const num = Number(str)
    return Number.isFinite(num) ? num.toFixed(2) : str
  }
  return str
}

function emitWriteResult(result) {
  emit({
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
  })
}

async function ensureWriteAuthenticated(page, context, timeoutMs) {
  try {
    await page.goto(config.reportUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs })
  } catch (error) {
    if (isNetworkError(error)) {
      return { ok: false, errorCode: 'NetworkUnreachable', message: '无法连接内网系统，请检查网络后重试' }
    }
    throw error
  }

  const account = page.getByRole('textbox', { name: '请输入账号' })
  if (await account.count()) {
    if (!config.username || !config.password) {
      return { ok: false, errorCode: 'SessionExpired', message: '内网会话已过期且未配置登录凭据，请前往设置重新登录' }
    }
    await account.fill(config.username)
    await page.getByRole('textbox', { name: '请输入密码' }).fill(config.password)
    await page.getByRole('button', { name: '登录' }).click()
    try {
      await page.waitForURL(
        url => url.hostname.toLowerCase().includes('fr.tz.com.cn') && !url.pathname.toLowerCase().includes('login'),
        { timeout: timeoutMs },
      )
      await page.waitForTimeout(500)
      if (await account.count()) {
        return { ok: false, errorCode: 'SessionExpired', message: '内网登录失败，请前往设置核对账号密码' }
      }
      fs.mkdirSync(path.dirname(config.authStatePath), { recursive: true })
      await context.storageState({ path: config.authStatePath })
    } catch {
      return { ok: false, errorCode: 'SessionExpired', message: '内网会话已过期或登录超时，请前往设置重新登录' }
    }
  }

  return { ok: true }
}

async function findTargetWriteFrame(page, target, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      if (frame === page.mainFrame()) continue
      const url = frame.url() || ''
      if (target.entryId && url.includes(target.entryId) && await frame.locator(target.queryButton).count()) {
        return frame
      }
    }
    for (const frame of page.frames()) {
      if (frame !== page.mainFrame() && await frame.locator(target.queryButton).count()) {
        return frame
      }
    }
    await page.waitForTimeout(200)
  }
  throw new Error('未找到 FineReport 填报 iframe')
}

async function openWriteReportFrame(page, target, timeoutMs) {
  const reportPath = Array.isArray(target.reportPath) ? target.reportPath : []
  if (reportPath.length >= 3) {
    await page.locator('.bi-basic-button.cursor-pointer.bi-node').click({ timeout: timeoutMs })
    await page.locator('div').filter({ hasText: new RegExp(`^${reportPath[1]}$`) }).nth(1).click({ timeout: timeoutMs })
    await page.locator('div').filter({ hasText: new RegExp(`^${reportPath[2]}$`) }).first().click({ timeout: timeoutMs })
  }
  return findTargetWriteFrame(page, target, timeoutMs)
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

function parseFineReportInfo(raw) {
  if (raw == null) return { success: null, message: '' }
  let obj = raw
  if (typeof obj === 'string') {
    const trimmed = obj.trim()
    if (!trimmed) return { success: null, message: '' }
    try {
      obj = JSON.parse(trimmed)
    } catch {
      return { success: null, message: trimmed.slice(0, 120) }
    }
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

async function queryWriteReportDate(page, frame, target, reportDate, timeoutMs) {
  const dateSetByWidget = await frame.evaluate(({ widgetName, dateVal }) => {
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

  if (!dateSetByWidget) {
    const dateInput = frame.getByRole('textbox').nth(2)
    await dateInput.click()
    await dateInput.press('ControlOrMeta+a')
    await dateInput.fill(reportDate)
  }

  let sessionExpired = false
  const refreshPromise = page.waitForResponse(response => {
    if (response.status() === 401 || (response.url() || '').toLowerCase().includes('/login')) {
      sessionExpired = true
      return true
    }
    const params = getReportViewParams(response.request())
    return Boolean(params && params.get('op') === 'fr_write' && params.get('cmd') === 'read_w_content')
  }, { timeout: timeoutMs })

  await frame.locator(target.queryButton).click({ timeout: timeoutMs })
  const refresh = await refreshPromise
  if (sessionExpired || refresh.status() === 401) {
    return { ok: false, errorCode: 'SessionExpired', message: '内网会话已过期，请前往设置重新登录' }
  }
  if (!refresh.ok()) {
    throw new Error(`报表查询失败：HTTP ${refresh.status()}`)
  }
  await refresh.finished()
  await page.waitForTimeout(800)
  return { ok: true }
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
        const globalDirty = typeof g.isDirty === 'function' ? Boolean(g.isDirty()) : false
        return { usedApi: true, readBack, isDirty: tdDirty || globalDirty }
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
  await frame.page().waitForTimeout(150)
  return { cell, mode: 'dom' }
}

async function writeRow() {
  const timeoutMs = Math.max(15, Number(config.queryTimeoutSeconds) || 30) * 1000
  const target = config.target || {}
  const fields = Array.isArray(config.fields) ? config.fields : []
  const skipIfUnchanged = config.skipIfUnchanged !== false
  const browser = await chromium.launch(buildLaunchOptions(config.reportUrl))

  try {
    const contextOptions = { locale: 'zh-CN' }
    if (config.authStatePath && fs.existsSync(config.authStatePath)) {
      contextOptions.storageState = config.authStatePath
    }
    const context = await browser.newContext(contextOptions)
    const page = await context.newPage()

    // Step 1: Session reuse & auto-relogin
    const authOutcome = await ensureWriteAuthenticated(page, context, timeoutMs)
    if (!authOutcome.ok) {
      emitWriteResult({ ok: false, outcome: 'failed', errorCode: authOutcome.errorCode, message: authOutcome.message })
      return
    }

    // Step 2: Navigate to target report & zero-offset date query
    const frame = await openWriteReportFrame(page, target, timeoutMs)
    const queryOutcome = await queryWriteReportDate(page, frame, target, config.reportDate, timeoutMs)
    if (!queryOutcome.ok) {
      emitWriteResult({ ok: false, outcome: 'failed', errorCode: queryOutcome.errorCode, message: queryOutcome.message })
      return
    }

    // Step 3: Read all target cells, diff, and apply 2-level dirty-marking
    const cellsToWrite = []
    const skippedCells = []
    for (const field of fields) {
      const targetNorm = normalizeCellValue(field.value, field.format)
      if (!targetNorm) {
        if (field.onEmpty === 'fail') {
          emitWriteResult({
            ok: false,
            outcome: 'failed',
            errorCode: 'MissingRequiredField',
            message: `缺少必填同步字段「${field.label || field.cell}」，已取消同步`,
          })
          return
        }
        if (field.onEmpty === 'keep') {
          skippedCells.push(field.cell)
          continue
        }
      }

      const currentRaw = await frame.evaluate(cell => {
        const g = typeof _g === 'function' ? _g() : null
        return g && typeof g.getCellValue === 'function' ? g.getCellValue(cell) : null
      }, field.cell)
      const currentNorm = normalizeCellValue(currentRaw, field.format)

      if (skipIfUnchanged && currentNorm === targetNorm) {
        skippedCells.push(field.cell)
        continue
      }

      cellsToWrite.push({
        cell: field.cell,
        label: field.label || field.cell,
        targetValue: targetNorm,
        format: field.format,
      })
    }

    if (cellsToWrite.length === 0) {
      emitWriteResult({
        ok: true,
        outcome: 'synced',
        unchanged: true,
        updatedCells: [],
        skippedCells,
      })
      return
    }

    const cellWriteModes = []
    for (const item of cellsToWrite) {
      const res = await applyCellWriteTwoLevel(frame, item.cell, item.targetValue, item.format)
      cellWriteModes.push(`${res.cell}:${res.mode}`)
    }

    // Step 4: Attach listeners BEFORE clicking submit; eliminate async race & capture concise diagnostics
    let verifyDone = false
    let verifyFailedMsg = null
    let submitConfirmed = false
    let clearStashDone = false
    let sessionExpiredOnSubmit = false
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
        if (msg) capturedDialogs.push(msg.slice(0, 80))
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
          try {
            const json = JSON.parse(text)
            const info = parseFineReportInfo(json.fr_verifyinfo ?? json)
            if (info.success === false) {
              verifyFailedMsg = info.message || '内网数据校验未通过'
            }
          } catch {
            // ignore non-JSON body
          }
          verifyDone = true
          tryResolveSubmit()
        } else if (cmd === 'submit_w_report') {
          const text = await response.text().catch(() => '')
          try {
            const json = JSON.parse(text)
            const info = parseFineReportInfo(json.fr_submitinfo ?? json)
            if (info.success === true) {
              submitConfirmed = true
            } else if (info.success === false) {
              verifyFailedMsg = info.message || '内网提交返回失败'
            }
          } catch {
            if (response.ok()) submitConfirmed = true
          }
          tryResolveSubmit()
        } else if (cmd === 'clearstash') {
          clearStashDone = true
          tryResolveSubmit()
        }
      } catch {
        // ignore listener parse error
      }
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

    if (sessionExpiredOnSubmit) {
      emitWriteResult({ ok: false, outcome: 'failed', errorCode: 'SessionExpired', message: '内网会话已过期，请前往设置重新登录' })
      return
    }
    if (verifyFailedMsg) {
      emitWriteResult({ ok: false, outcome: 'failed', errorCode: 'WriteVerifyFailed', message: verifyFailedMsg })
      return
    }
    if (!verifyDone || !submitConfirmed || !clearStashDone) {
      const uiTips = []
      for (const ctx of [frame, page]) {
        try {
          const tip = await ctx.locator('.fr-core-window, .fr-msg-toast, .x-dialog').first().innerText({ timeout: 500 })
          const cleaned = String(tip || '').replace(/\s+/g, ' ').trim()
          if (cleaned) uiTips.push(cleaned.slice(0, 80))
        } catch {
          // ignore
        }
      }
      const allTips = Array.from(new Set([...capturedDialogs, ...uiTips]))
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

      emitWriteResult({
        ok: false,
        outcome: 'uncertain',
        errorCode: 'SubmitReceiptUnknown',
        message: `提交未收到完整回执，请到内网核对（${parts.join(' | ')}）`,
      })
      return
    }

    // Step 5: Second query & readback confirmation
    const reQueryOutcome = await queryWriteReportDate(page, frame, target, config.reportDate, timeoutMs)
    if (!reQueryOutcome.ok) {
      emitWriteResult({
        ok: false,
        outcome: 'uncertain',
        errorCode: 'ReadbackSessionExpired',
        message: '提交已完成但刷新回读时会话过期，请到内网核对',
      })
      return
    }

    const mismatches = []
    for (const item of cellsToWrite) {
      const actualRaw = await frame.evaluate(cell => {
        const g = typeof _g === 'function' ? _g() : null
        return g && typeof g.getCellValue === 'function' ? g.getCellValue(cell) : null
      }, item.cell)
      const actualNorm = normalizeCellValue(actualRaw, item.format)
      if (actualNorm !== item.targetValue) {
        mismatches.push({
          cell: item.cell,
          label: item.label,
          expected: item.targetValue,
          actual: actualNorm,
        })
      }
    }

    if (mismatches.length > 0) {
      emitWriteResult({
        ok: false,
        outcome: 'uncertain',
        errorCode: 'ReadbackMismatch',
        message: '提交后刷新回读与预期不一致，请到内网核对',
        mismatches,
      })
      return
    }

    emitWriteResult({
      ok: true,
      outcome: 'synced',
      unchanged: false,
      updatedCells: cellsToWrite.map(c => c.cell),
      skippedCells,
    })
  } catch (error) {
    if (isNetworkError(error)) {
      emitWriteResult({ ok: false, outcome: 'failed', errorCode: 'NetworkUnreachable', message: '无法连接内网系统，请检查网络后重试' })
      return
    }
    throw error
  } finally {
    await browser.close()
  }
}

const run = config.mode === 'auth'
  ? authenticate()
  : config.mode === 'write'
    ? writeRow()
    : collect()

run.catch(error => { console.error(error.message); process.exitCode = 1 })
