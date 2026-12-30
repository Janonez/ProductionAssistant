'use strict';
const {chromium}=require('playwright');
const http=require('node:http'),fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const dist=path.resolve(__dirname,'../../src/ProductionAssistant.Web/dist');
async function checkHistoryNavLayout(page){
  const layout=await page.evaluate(()=>{
    const header=document.querySelector('[aria-label="页面工具栏"]'),nav=header.querySelector('[data-slot="history-nav"]'),back=header.querySelector('[data-slot="history-back"]'),forward=header.querySelector('[data-slot="history-forward"]'),actions=header.querySelector('[data-slot="header-actions"]');
    const sidebarBrand=document.querySelector('[data-slot="header-sidebar-brand"]');
    const backRect=back.getBoundingClientRect(),forwardRect=forward.getBoundingClientRect(),navRect=nav.getBoundingClientRect(),brandRect=sidebarBrand?sidebarBrand.getBoundingClientRect():null;
    return {breadcrumbCount:header.querySelectorAll('[data-slot="breadcrumb"]').length,navCount:header.querySelectorAll('[data-slot="history-nav"]').length,height:header.getBoundingClientRect().height,overflow:header.scrollWidth>header.clientWidth,navLeft:navRect.left,brandRight:brandRect?brandRect.right:null,navRight:navRect.right,actionsLeft:actions?actions.getBoundingClientRect().left:header.getBoundingClientRect().right,backWidth:backRect.width,backHeight:backRect.height,forwardWidth:forwardRect.width,forwardHeight:forwardRect.height};
  });
  assert.equal(layout.breadcrumbCount,0,'header must not render breadcrumb');
  assert.equal(layout.navCount,1);assert.equal(layout.height,44);assert.equal(layout.overflow,false);
  if(layout.brandRight!==null)assert.ok(Math.abs(layout.navLeft-layout.brandRight-12)<=2,`history nav left (${layout.navLeft}) must sit 12px from sidebar brand right (${layout.brandRight})`);
  assert.ok(layout.navRight<=layout.actionsLeft+1,'history nav must not overlap Header actions');
  assert.ok(layout.backWidth>=28&&layout.backHeight>=28,`back button (${layout.backWidth}x${layout.backHeight}) must be >= 28x28`);
  assert.ok(layout.forwardWidth>=28&&layout.forwardHeight>=28,`forward button (${layout.forwardWidth}x${layout.forwardHeight}) must be >= 28x28`);
}
async function checkSidebarInsetGeometry(page,label){
  const metrics=await page.evaluate(()=>{
    const inset=document.querySelector('[data-slot="sidebar-inset"]');
    const sidebar=document.querySelector('[data-slot="sidebar-container"]');
    const rect=inset.getBoundingClientRect();
    const cs=getComputedStyle(inset);
    const sidebarCs=getComputedStyle(sidebar);
    return {
      viewportHeight:window.innerHeight,
      viewportWidth:window.innerWidth,
      top:rect.top,
      bottom:rect.bottom,
      right:rect.right,
      bottomGap:window.innerHeight-rect.bottom,
      rightGap:window.innerWidth-rect.right,
      borderBottomLeftRadius:parseFloat(cs.borderBottomLeftRadius),
      borderBottomRightRadius:parseFloat(cs.borderBottomRightRadius),
      boxShadow:cs.boxShadow,
      sidebarBorderRightWidth:parseFloat(sidebarCs.borderRightWidth),
    };
  });
  console.log(`SplitView geometry (${label}):`,JSON.stringify(metrics));
  assert.ok(metrics.top>=40,`inset top (${metrics.top}) must be >= 40`);
  assert.ok(Math.abs(metrics.bottomGap)<=1,`inset bottomGap (${metrics.bottomGap}) must be <= 1`);
  assert.ok(Math.abs(metrics.rightGap)<=1,`inset rightGap (${metrics.rightGap}) must be <= 1`);
  assert.equal(metrics.borderBottomLeftRadius,0,`inset borderBottomLeftRadius must be 0`);
  assert.equal(metrics.borderBottomRightRadius,0,`inset borderBottomRightRadius must be 0`);
  assert.equal(metrics.boxShadow,'none','inset must have no boxShadow');
  assert.equal(metrics.sidebarBorderRightWidth,1,'sidebar right hairline border must be 1px');
  return metrics;
}
async function groupLayout(page){
  await page.evaluate(()=>document.fonts.ready);
  await page.waitForFunction(()=>![...document.querySelector('[aria-label="集团填报工作台"]').getAnimations({subtree:true})].some(animation=>animation.playState==='running'&&Number.isFinite(animation.effect?.getComputedTiming().endTime)));
  return page.evaluate(()=>{
    const workbench=document.querySelector('[aria-label="集团填报工作台"]'),scroll=document.querySelector('.pa-page-scroll'),panel=workbench.querySelector('[role="tabpanel"][data-state="active"]');
    // Compare the shared panel boundary and its immediate content across top-level tabs.
    return {left:workbench.getBoundingClientRect().left,width:workbench.getBoundingClientRect().width,contentLeft:panel.getBoundingClientRect().left,contentWidth:panel.firstElementChild?.getBoundingClientRect().width,tabLeft:workbench.querySelector('[role="tablist"]').getBoundingClientRect().left,clientWidth:scroll.clientWidth,scrollWidth:scroll.offsetWidth,gutter:getComputedStyle(scroll).scrollbarGutter,overflow:scroll.scrollHeight>scroll.clientHeight};
  });
}
async function main(){
  await fs.mkdir(path.resolve(__dirname,'../../artifacts'),{recursive:true});
  const server=http.createServer(async(req,res)=>{try{const url=new URL(req.url,'http://localhost');const file=path.resolve(dist,'.'+(url.pathname==='/'?'/index.html':url.pathname));if(!file.startsWith(dist+path.sep)){res.writeHead(403);res.end();return;}res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':file.endsWith('.html')?'text/html':'application/octet-stream');res.end(await fs.readFile(file));}catch{res.writeHead(404);res.end();}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const browser=await chromium.launch({channel:'msedge',headless:true,ignoreDefaultArgs:['--hide-scrollbars'],args:['--no-proxy-server']});
  const page=await browser.newPage({viewport:{width:1200,height:900}}),pageErrors=[];
  page.on('pageerror',error=>pageErrors.push(error.message));
  try{
    await page.addInitScript(()=>{
      let receive;
      let summary={configRevision:0,state:'NotConnected'};
      const config={documentUrl:'https://docs.qq.com/sheet/fixture',fields:[],rules:{}};
      let groupConfiguration = { revision: 0, businesses: [], hasBusiness: false, nextRunAt: null,
        readiness: { totalBusinesses: 0, runnableBusinesses: 0, needsRebindCount: 0, needsPositionCount: 0, verificationErrorCount: 0, issues: [{ scope: 'business', code: 'NoBusinesses', message: '尚未添加填报业务，请先添加业务并录制填报位置。' }] },
        rules: { automatic: false, time: '08:45', weekdays: [1, 2, 3, 4, 5, 6, 0], missingData: 'wait', retryMinutes: 10, retryUntil: '18:00' },
        dataOptions: [{ value: 'table/runtime', label: '设备 · 运行时长', sourceId: 'table', fieldId: 'runtime' },
          { value: 'table/stock', label: '设备 · 入库量', sourceId: 'table', fieldId: 'stock' }] };
      window.paHost={addEventListener:(_,fn)=>receive=fn,postMessage:request=>{
        if(request.type==='app.serviceState'||request.type==='app.ready'){queueMicrotask(()=>receive({data:{type:'service.state',data:{state:'Ready'}}}));return;}
        if(!request.id)return;
        window.operations=(window.operations||[]).concat(request.operation);
        let data=request.operation==='automation.list'?{availableTaskTypes:['daily_report','notion_fill','tencent_sheet_fill'],tasks:[{id:'fixture',taskType:'tencent_sheet_fill',taskTypeName:'腾讯文档填报',name:'生产月报填报（本地测试数据）',schedule:'手动测试',isEnabled:false,schedulingAvailable:false,status:'pending-test',connectionStatus:'腾讯文档',lastRun:'暂无运行记录'}]}:request.operation==='tencentSheet.get'?{id:'fixture',config,businessDate:'2026-08-31'}:{};
        if(request.operation==='tencentSheet.create'){config.documentUrl=request.payload.documentUrl;data={id:'fixture'};}
        if(request.operation==='tencentSheet.getConnectionSummary')data=summary;
        if(request.operation==='groupSubmission.getConfiguration')data=structuredClone(groupConfiguration);
        if(request.operation==='groupSubmission.saveConfiguration'){
          const {revision, business, businesses, businessPositions, deleteBusinessId, deleteBusinessIds, rules} = request.payload;
          if(revision !== groupConfiguration.revision || window.rejectGroupSave) {
            window.rejectGroupSave = false;
            data = { error: '配置已在其他窗口更新。请刷新后核对你的修改。', conflict: true };
          } else {
            if(business) {
              const exists = groupConfiguration.businesses.some(item => item.id === business.id);
              groupConfiguration.businesses = exists
                ? groupConfiguration.businesses.map(item => item.id === business.id ? business : item)
                : [...groupConfiguration.businesses, business];
            }
            if(Array.isArray(businesses)) {
              groupConfiguration.businesses = [...groupConfiguration.businesses, ...businesses];
            }
            if(Array.isArray(businessPositions)) {
              const map = new Map(businessPositions.map(u => [u.id, u.position]));
              groupConfiguration.businesses = groupConfiguration.businesses.map(item => map.has(item.id) ? {...item, position: map.get(item.id)} : item);
            }
            if(deleteBusinessId) groupConfiguration.businesses = groupConfiguration.businesses.filter(item => item.id !== deleteBusinessId);
            if(Array.isArray(deleteBusinessIds)) {
              const removed = new Set(deleteBusinessIds);
              groupConfiguration.businesses = groupConfiguration.businesses.filter(item => !removed.has(item.id));
            }
            if(rules) groupConfiguration.rules = rules;
            const totalBusinesses = groupConfiguration.businesses.length;
            const runnableBusinesses = groupConfiguration.businesses.filter(item => item.position?.status === 'configured' && item.position?.verification?.status !== 'error').length;
            const needsPositionCount = groupConfiguration.businesses.filter(item => item.position?.status === 'unconfigured' || item.position?.status === 'invalid').length;
            const verificationErrorCount = groupConfiguration.businesses.filter(item => item.position?.status === 'configured' && item.position?.verification?.status === 'error').length;
            groupConfiguration.readiness = { totalBusinesses, runnableBusinesses, needsRebindCount: 0, needsPositionCount, verificationErrorCount, issues: [] };
            groupConfiguration.hasBusiness = runnableBusinesses > 0;
            groupConfiguration.nextRunAt = groupConfiguration.hasBusiness && groupConfiguration.rules.automatic ? '2026-11-25T'+groupConfiguration.rules.time+':00' : null;
            groupConfiguration.revision++;
            data = { configuration: structuredClone(groupConfiguration) };
          }
        }
        if(request.operation==='tencentSheet.positionRecordStart'){
          const steps = request.payload.steps || [];
          window.__posSession = { id: 'ui-pos-session', steps, polls: 0 };
          data = {
            sessionId: 'ui-pos-session',
            state: 'recording',
            stepIndex: 0,
            totalSteps: steps.length,
            currentBusinessId: steps[0]?.businessId ?? null,
            stepMode: 'waiting',
            activeSheetName: '下料、焊接（26年12月）',
            banner: { capturing: true, status: 'waiting', stepText: `第 1/${steps.length} 步：请点击 ${steps[0]?.name || ''} 任意一天要填数的格子`, echoText: '', showPrev: true, canPrev: false, showSkip: true, canSkip: true, cancelLabel: '取消 (Esc)' },
            items: steps.map(s => ({ businessId: s.businessId, name: s.name, skipped: false, position: null })),
            preview: null, errorCode: null, errorMessage: null, eventSeq: 1, events: []
          };
        }
        if(request.operation==='tencentSheet.positionRecordStatus'||request.operation==='tencentSheet.positionRecordAction'){
          const sess = window.__posSession || { id: 'ui-pos-session', steps: [], polls: 0 };
          sess.polls++;
          data = {
            sessionId: sess.id,
            state: 'finished',
            stepIndex: Math.max(0, sess.steps.length - 1),
            totalSteps: sess.steps.length,
            currentBusinessId: null,
            stepMode: 'finished',
            activeSheetName: '下料、焊接（26年12月）',
            banner: { capturing: false, status: 'captured', stepText: '录制完成，已在表格中高亮预览位置，请返回软件确认保存', echoText: `已预览 ${sess.steps.length} 项`, showPrev: false, showSkip: false, cancelLabel: '关闭提示 (Esc)' },
            items: sess.steps.map((s, idx) => ({
              businessId: s.businessId,
              name: s.name,
              skipped: false,
              position: {
                status: 'configured',
                mode: 'identity',
                summary: `下料 · ${s.name} · 按日期找列`,
                identity: {
                  version: 1,
                  sheet: { template: '下料、焊接（{yy}年{M}月）', sample: '下料、焊接（26年12月）' },
                  axis: 'columns',
                  date: { format: '{yyyy}年{M}月{d}日', span: 1, offset: 0 },
                  crossLabels: [],
                  pathLabels: ['下料', s.name, '吨'],
                  evidence: { date: '2026-12-01', address: 'F' + (9 + idx), sheet: '下料、焊接（26年12月）' }
                }
              }
            })),
            preview: {
              date: '2027-01-01',
              dateReason: 'next-month',
              sheet: '下料、焊接（27年1月）',
              items: sess.steps.map((s, idx) => ({
                businessId: s.businessId,
                sheet: '下料、焊接（27年1月）',
                address: 'F' + (9 + idx),
                color: ['#C2703D', '#2563EB', '#059669', '#7C3AED'][idx % 4],
                matchedDays: 31,
                totalDaysInMonth: 31,
                firstDate: '2027-01-01',
                lastDate: '2027-01-31',
                firstAddress: 'F' + (9 + idx),
                lastAddress: 'AJ' + (9 + idx),
                spacingText: '逐列相邻',
                missingDates: [],
                crossMonthVerified: true
              }))
            },
            errorCode: null, errorMessage: null, eventSeq: 2 + sess.polls, events: []
          };
        }
        if(request.operation==='tencentSheet.positionRecordCancel')data={cancelled:true};
        if(request.operation==='tencentSheet.positionPreview'){
          data = request.payload.clear ? { cleared: true } : {
            date: '2026-12-03',
            dateReason: 'today',
            sheet: '下料、焊接（26年12月）',
            items: (request.payload.items || []).map((it, idx) => ({
              businessId: it.businessId,
              sheet: '下料、焊接（26年12月）',
              address: 'H' + (9 + idx),
              color: ['#C2703D', '#2563EB', '#059669', '#7C3AED'][idx % 4],
              matchedDays: 31,
              totalDaysInMonth: 31,
              firstDate: '2026-12-01',
              lastDate: '2026-12-31',
              firstAddress: 'F' + (9 + idx),
              lastAddress: 'AJ' + (9 + idx),
              spacingText: idx === 1 ? '每隔 1 列' : '逐列相邻',
              missingDates: [],
              crossMonthVerified: false
            }))
          };
        }
        const baseRun={runId:'old-run',planToken:'plan-old',configurationRevision:0,documentId:'fixture',documentRevision:1,targetDate:'2026-08-30',businessDateMode:'yesterday',conflictPolicy:'ask',trigger:'automatic',status:'uncertain',startedAt:'2026-08-31T08:30:00+08:00',finishedAt:'2026-08-31T08:30:05+08:00',blockingError:null,summary:{total:1,attempted:1,completed:0,alreadySame:0,conflictPending:0,conflictSkipped:0,missingData:0,blocked:0,failed:0,uncertain:1},diagnostics:{closedPreviewWindow:false},items:[{businessId:'cut',businessName:'下料量',status:'uncertain',valueText:'0',numericValue:0,unit:'吨',target:{sheetName:'8月',address:'F9'},errorCode:'WriteStateUncertain',errorMessage:'刷新回读未确认'}]};
        if(request.operation==='groupSubmission.getRuns'){
          data={runs:Number.isInteger(window.historyCount)?Array.from({length:window.historyCount},(_,index)=>({...baseRun,runId:`run-${index}`})):[baseRun]};
        }
        if(request.operation==='tencentSheet.runs')data={runs:[]};
        if(request.operation.startsWith('tencentSheet.session') || request.operation.startsWith('settings.tencentSession')){
          window.sessionOperations=(window.sessionOperations||[]).concat(request.operation);
          if(request.operation.endsWith('Open'))window.sessionState='login-required';
          if(request.operation.endsWith('Close'))window.sessionState='closed';
          const state=window.sessionState||'closed',authenticated=['authenticated','access-denied'].includes(state);
          data={state,browserOpen:state!=='closed',authentication:authenticated?'authenticated':state==='login-required'?'required':'unknown',documentAccess:state==='authenticated'?'allowed':state==='access-denied'?'denied':'unknown',editPermission:'unknown',verifiedAt:null,message:'本地会话 UI 测试状态'};
          if(request.operation==='settings.tencentSessionVerify' && window.verifyGroupConnection){
            window.verifyGroupConnection=false;
            const checkedAt=new Date().toISOString(), targetDocumentUrl=request.payload.documentUrl;
            summary={configRevision:0,state:'Connected',confirmedAt:checkedAt};
            data={...data,state:'authenticated',browserOpen:true,authentication:'authenticated',authenticationSource:'server',
              authenticationObservedAt:checkedAt,verifiedAt:checkedAt,documentCheckedAt:checkedAt,documentAccess:'allowed',
              editPermission:'editable',documentType:'spreadsheet',documentIdentity:targetDocumentUrl,targetDocumentUrl,
              permissionCheck:{expiresAt:checkedAt}};
          }
        }
        if(request.operation==='tencentSheet.save'){Object.assign(config,request.payload.config);window.savedConfig=request.payload.config;data={id:'fixture',config,businessDate:'2026-08-31'};}
        if(request.operation==='tencentSheet.sources')data={sources:[{id:'source',name:'质量数据库'}]};
        if(request.operation==='tencentSheet.schema')data={fields:[{id:'value',name:'合格件数',type:'number'},{id:'date',name:'生产日期',type:'date'}]};
        queueMicrotask(()=>{
          const response={id:request.id,ok:true,data};
          receive({data:response});
        });
      }};
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/?route=daily-report`);
    await page.getByRole('button',{name:'生产月报填报（本地测试数据）',exact:true}).waitFor();
    await checkHistoryNavLayout(page);
    await page.evaluate(()=>{
      window.groupFlashes=[];
      window.groupObserver=new MutationObserver(()=>{
        if(document.querySelector('[data-sidebar="content"] button[aria-current="page"]')?.textContent==='集团填报'){
          const legacy=document.querySelector('[data-page-route] .automation-list-page');
          if(legacy)window.groupFlashes.push(legacy.textContent);
        }
      });
      window.groupObserver.observe(document.body,{childList:true,subtree:true,characterData:true});
    });
    await page.getByRole('button',{name:'集团填报',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('[data-sidebar="content"] button[aria-current="page"]')?.textContent==='集团填报');
    await checkHistoryNavLayout(page);
    assert.equal(await page.getByRole('button',{name:'集团填报',exact:true}).getAttribute('aria-current'),'page');
    const workbench=page.getByRole('region',{name:'集团填报工作台',exact:true});
    await workbench.waitFor();
    assert.deepEqual(await workbench.getByRole('tab').allTextContents(),['概览','记录','配置']);
    assert.equal(await workbench.locator('.automation-list-page').count(),0);
    assert.equal(await workbench.getByRole('button',{name:'新建任务',exact:true}).count(),0);
    assert.equal(await workbench.locator('[aria-label="填报状态"]').count(),1);
    assert.ok((await workbench.locator('[aria-label="目标文档信息"]').textContent()).includes('2026-08-31'));
    assert.ok((await workbench.locator('[aria-label="填报状态"]').textContent()).includes('还没有取今天的数据'));
    assert.deepEqual(await page.evaluate(()=>{window.groupObserver.disconnect();return window.groupFlashes;}),[],'no automation task content while entering the cold group route');
    await page.setViewportSize({width:1600,height:900});
    const shortLayout=await groupLayout(page);
    await checkSidebarInsetGeometry(page,'short');
    await workbench.getByRole('tab',{name:'配置',exact:true}).click();
    const tallLayout=await groupLayout(page);
    await checkSidebarInsetGeometry(page,'tall');
    console.log('Group layout measurement:',JSON.stringify({shortLayout,tallLayout}));
    assert.equal(shortLayout.gutter,'stable');assert.equal(tallLayout.gutter,'stable');
    assert.equal(shortLayout.overflow,false);
    assert.equal(shortLayout.left,tallLayout.left);assert.equal(shortLayout.width,tallLayout.width);
    await workbench.getByRole('tab',{name:'概览',exact:true}).click();
    await page.setViewportSize({width:1200,height:900});
    assert.equal(await workbench.locator('[aria-label="填报状态"]').evaluate(el=>!!el.closest('[data-shadcn-surface]')&&!el.closest('.pa-legacy-content')),true);
    await workbench.getByRole('tab',{name:'配置',exact:true}).click();
    await workbench.getByRole('button',{name:'文档更多操作',exact:true}).click();
    await page.getByRole('menuitem',{name:'更换文档',exact:true}).click();
    const connectionInput=workbench.getByLabel('文档链接',{exact:true});
    await connectionInput.fill('https://docs.qq.com/sheet/t2-saved');
    assert.equal(await workbench.locator('[data-connection-state=notConnected]').count(),1);
    assert.equal(await workbench.locator('#submission-settings-web [data-slot=item][data-variant=outline]').count(),1);
    assert.equal((await workbench.locator('#submission-settings-web [data-slot=item]').boundingBox()).height,56);
    await workbench.getByRole('tab',{name:'概览',exact:true}).click();
    await workbench.getByRole('tab',{name:'配置',exact:true}).click();
    assert.equal(await connectionInput.inputValue(),'https://docs.qq.com/sheet/t2-saved');
    await workbench.getByRole('button',{name:'连接',exact:true}).click();
    await workbench.getByLabel('文档名称',{exact:true}).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.savedConfig),{documentUrl:'https://docs.qq.com/sheet/t2-saved'});
    await workbench.getByRole('tab',{name:'记录',exact:true}).click();
    const historyRegion=workbench.locator('[aria-label="集团填报历史"]');
    await historyRegion.getByText('结果待确认',{exact:true}).waitFor();
    await historyRegion.locator('button').first().click();
    const historySheet=page.locator('[data-slot="sheet-content"]');
    await historySheet.waitFor();
    const sheetBox=await historySheet.boundingBox();
    assert.ok(sheetBox && sheetBox.y>=44,`history sheet top (${sheetBox?.y}) must be >= 44`);
    await historySheet.getByText('下料量',{exact:true}).waitFor();
    await historySheet.getByText('0 吨',{exact:true}).waitFor();
    await historySheet.getByText('刷新回读未确认',{exact:true}).waitFor();
    await historySheet.getByRole('button',{name:'关闭',exact:true}).click();
    await historySheet.waitFor({state:'hidden'});
    const historyReads=await page.evaluate(()=>window.operations.filter(operation=>operation==='groupSubmission.getRuns').length);
    await page.evaluate(()=>{window.retainedHistory=document.querySelector('[aria-label="集团填报历史"]');window.retainedSettings=document.querySelector('[aria-label="集团填报设置"]');});
    for(const tab of ['配置','记录','配置','记录'])await workbench.getByRole('tab',{name:tab,exact:true}).click();
    assert.equal(await page.evaluate(()=>window.operations.filter(operation=>operation==='groupSubmission.getRuns').length),historyReads,'tab navigation reuses local history');
    assert.equal(await page.evaluate(()=>window.retainedHistory===document.querySelector('[aria-label="集团填报历史"]')&&window.retainedSettings===document.querySelector('[aria-label="集团填报设置"]')),true,'settings and history retain their DOM');
    assert.equal(await workbench.locator('[data-slot=skeleton],.skeleton-block').count(),0,'local group content has no skeleton');
    await workbench.getByRole('tab',{name:'概览',exact:true}).click();
    for(const width of [1600,960]){
      await page.setViewportSize({width,height:900});
      const reference=await groupLayout(page);
      for(const count of [0,60]){
        await page.evaluate(count=>window.historyCount=count,count);
        for(const tab of ['记录','配置','概览']){
          await workbench.getByRole('tab',{name:tab,exact:true}).click();
          if(tab==='记录'){
            await workbench.getByRole('button',{name:'刷新记录',exact:true}).click();
            if(count===0)await workbench.getByText('暂无执行记录。',{exact:true}).waitFor();
            else await page.waitForFunction(count=>document.querySelectorAll('[aria-label="集团填报历史"] ul > li').length===count,count);
          }
          const current=await groupLayout(page);
          assert.equal(await page.locator('[data-slot="breadcrumb"]').count(),0,'page tabs do not create breadcrumbs');
          for(const key of ['left','width','contentLeft','contentWidth','tabLeft','clientWidth'])assert.equal(current[key],reference[key],`${width}px / ${count} history rows / ${tab} / ${key}`);
          if(tab==='记录')assert.equal(current.overflow,count>0);
        }
      }
      console.log(`PASS: stable tab and content edges at ${width}px with empty/60-row history and settings navigation, after finite animations finish`);
    }
    await page.evaluate(()=>delete window.historyCount);
    await page.setViewportSize({width:1200,height:900});
    await page.evaluate(()=>document.fonts.ready);
    for(const width of [1100,960,720]){
      await page.setViewportSize({width,height:760});
      assert.equal(await workbench.evaluate(el=>el.scrollWidth>el.clientWidth),false,`group workbench overflow at ${width}`);
      await checkHistoryNavLayout(page);
    }
    await page.setViewportSize({width:390,height:760});
    await checkHistoryNavLayout(page);
    await page.locator('[aria-label="页面工具栏"]').screenshot({path:path.resolve(__dirname,'../../artifacts/global-breadcrumb-narrow.png')});
    await page.setViewportSize({width:1200,height:900});
    await page.locator('[data-slot="sidebar-trigger"]').click();
    await page.waitForFunction(()=>![...document.querySelector('[data-slot="sidebar-wrapper"]').getAnimations({subtree:true})].some(animation=>animation.playState==='running'&&Number.isFinite(animation.effect?.getComputedTiming().endTime)));
    await checkHistoryNavLayout(page);
    await page.locator('[data-slot="sidebar-trigger"]').click();
    await page.waitForFunction(()=>![...document.querySelector('[data-slot="sidebar-wrapper"]').getAnimations({subtree:true})].some(animation=>animation.playState==='running'&&Number.isFinite(animation.effect?.getComputedTiming().endTime)));
    await checkHistoryNavLayout(page);
    await page.locator('[aria-label="页面工具栏"]').screenshot({path:path.resolve(__dirname,'../../artifacts/global-breadcrumb-desktop.png')});
    console.log('PASS: official global Breadcrumb updates on navigation, ignores page tabs and fits 390/720/960/1100/1200px Headers with expanded/collapsed sidebar');
    await workbench.screenshot({path:path.resolve(__dirname,'../../artifacts/group-submission-workbench.png')});
    assert.equal((await page.evaluate(()=>window.operations)).some(operation=>operation==='automation.setEnabled'),false);
    console.log('PASS: independent group business route, real-operation link save contract, draft retention, existing history snapshot and responsive shadcn surface');
    await require('./check-business-configuration.cjs')(page);
    assert.deepEqual(pageErrors,[]);
  }catch(error){
    try {console.error(JSON.stringify({url:page.url(),buttons:await page.getByRole('button').allTextContents(),controls:await page.getByRole('tabpanel').ariaSnapshot(),background:await page.evaluate(()=>({request:window.backgroundTest,response:window.backgroundResponse})),pageErrors},null,2));}
    catch {console.error('UI page diagnostics unavailable');}
    throw error;
  }finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
}
(async()=>{await main();await require('./check-document-connection-ui.cjs')();})().catch(error=>{console.error(error);process.exitCode=1;});
