'use strict';
const readline=require('node:readline');
const crypto=require('node:crypto');
const {TencentDocsBrowser}=require('./browser.cjs');
const {TencentSheetClient,explainError}=require('./client.cjs');
const core=require('./core.js');
const site=require('./site-adapter.cjs');
const browser=new TencentDocsBrowser(process.argv[2]);
const {TencentSession,documentUrl}=require('./session.cjs');
const {qrTiming}=require('./login.cjs');
const {PositionRecorder}=require('./position-recorder.cjs');
const {PreflightInspector}=require('./preflight-inspector.cjs');
const {WriteEngine}=require('./write-engine.cjs');
const session=new TencentSession(browser);
const client=new TencentSheetClient(browser);
const positionRecorder=new PositionRecorder(browser);
const preflightInspector=new PreflightInspector(browser,positionRecorder);
const writeEngine=new WriteEngine(browser,positionRecorder);
let observedRecorderLoginId=null;
let confirmation=null;
let teaching=null;
let siteValidation=null;
let sheetValidation=null;
let siteTestCell=null;
const signature=(config,plan,jobId)=>JSON.stringify({config,plan,jobId});
async function verifyWrite(config,plan,observe,source='write') {
  const permissionTargets=plan.rows.map(row=>({sheetName:plan.sheet,address:row.address}));
  const result=await session.run('sessionVerify',{...config,permissionTargets});
  observe(await session.connectionObservation(result,source));
  if(result.authentication!=='authenticated'||result.authenticationSource!=='server'||result.authenticationStale||
    result.documentAccess!=='allowed'||result.editPermission!=='editable'||!result.documentIdentity)
    throw Object.assign(Error('填写前未能确认当前认证、目标表格及编辑权限，本次未开始填写。'),{code:'WritePreflightUnconfirmed',phase:'check'});
  const denied=result.permissionCheck?.targets.find(target=>target.eligibility==='denied');
  if(denied)throw Object.assign(Error('当前账号无权填写 '+plan.sheet+' · '+denied.address+'，本次未开始填写。'),{code:'WriteTargetAccessDenied',phase:'check'});
}
async function ensureAuthenticated(config,source,observe) {
  const auth=browser.authentication;
  if(!auth)return;
  const maxWaitMs=Math.min(4000,(config.timeout||15)*1000);
  let state=await auth.waitForServerResult?.(maxWaitMs)??auth.snapshot();
  if(state.authentication==='unknown'&&auth.verify)state=await auth.verify();
  if(state.authentication==='required'&&state.authenticationSource==='server'&&!state.authenticationStale) {
    observe({invalidation:'LoginExpired',source,reasonCode:state.authenticationReason||'server-requires-login'});
    throw Object.assign(Error('当前登录已失效，请重新扫码登录。'),{code:'LoginRequired',reasonCode:state.authenticationReason||'server-requires-login',phase:'check'});
  }
  if(state.authentication==='unknown') {
    const diagnostic=state.authenticationReason==='timeout'?'Timeout':state.authenticationReason==='network-error'?'NetworkError':'PageIncomplete';
    observe({diagnostic,source,reasonCode:state.authenticationReason||'AuthenticationUnknown'});
  }
}
function normalize(raw={}) {
  const config=core.validate(raw);
  config.documentUrl=documentUrl(config.documentUrl);
  if(raw.webControls)config.webControls=site.normalizeControls(raw.webControls);
  return config;
}
async function readRetry(action) {
  for(let attempt=0;;attempt++)try{return await action();}catch(error){
    if(attempt===2||!/net::ERR_(?:CONNECTION_RESET|CONNECTION_TIMED_OUT|NETWORK_CHANGED)|temporarily unavailable/.test(error.message))throw error;
    await new Promise(resolve=>setTimeout(resolve,(attempt+1)*1000));
  }
}
async function teach(request,config) {
  confirmation=null;
  const {stage}=request;
  if(stage==='cancel'){teaching=null;return {message:'已取消本次示范，原模板保持不变。'};}
  if(stage==='start') {
    teaching=null;
    if(!core.fieldKeys(config).includes(request.metric))throw Error('请选择要示范的业务字段');
    const first=core.dateParts(request.firstDate),second=core.dateParts(request.secondDate);
    if(first.monthKey!==second.monthKey||second.day<=first.day)throw Error('请选择同一个月的两个日期，第二个日期须晚于第一个');
    if(config.sheetReferenceName)await client.selectSheet(config,core.sheetName(config,request.firstDate),{readOnly:true});
    else await client.ready(config,{readOnly:true});
    const sheet=await client.text(await client.one(config,'activeSheet'));
    const binding=core.sheetBinding(sheet), candidate={...config,...binding,capturedSheet:sheet,sheetReferenceName:sheet};
    if(core.sheetName(candidate,request.firstDate)!==sheet)
      throw Error('示范日期与当前月份工作表不一致，请选择该工作表中的日期');
    teaching={id:crypto.randomUUID(),jobId:request.jobId,signature:JSON.stringify(config),candidate,sheet,metric:request.metric,dates:[request.firstDate,request.secondDate],captures:{},expires:Date.now()+600000};
    return {sessionToken:teaching.id,step:'firstTarget',sheet,sheetMode:binding.sheetMode,message:'请在网页中选中第一个日期的填报格，然后记住位置。'};
  }
  const draft=teaching;
  if(!draft||draft.id!==request.sessionToken||draft.jobId!==request.jobId||draft.signature!==JSON.stringify(config)||draft.expires<Date.now())
    throw Error('示范已失效，请重新开始；已保存的模板未改变');
  if(stage==='capture') {
    const order=['firstTarget','secondTarget','dateHeader','label'];
    const slot=order.find(key=>!draft.captures[key]);
    if(!slot||request.slot!==slot)throw Error('请按引导顺序记住位置');
    const capture=await client.captureSelection(config,draft.sheet);
    if(slot==='secondTarget')core.inferRule([{date:draft.dates[0],address:draft.captures.firstTarget.address},{date:draft.dates[1],address:capture.address}]);
    if(slot==='dateHeader'&&!core.dateFormats.some(format=>core.formatDate(draft.dates[0],format)===capture.value))
      throw Error('此单元格未显示第一个示范日期，请选中对应的日期表头');
    if(slot==='label'&&(!capture.value.trim()||capture.value.length>300||/^\d+(?:\.\d+)?$/.test(capture.value.trim())))
      throw Error('请选择带文字的项目名称、公司或材料表头，不要选择数字或空白格');
    draft.captures[slot]=capture;
    return {step:order.find(key=>!draft.captures[key])||'preview',capture,slot,message:'已记住 '+capture.address+'，未填写数据。'};
  }
  if(stage==='preview') {
    const c=draft.captures;
    if(!c.firstTarget||!c.secondTarget||!c.dateHeader||!c.label)throw Error('请先完成四次位置示范');
    const inferred=core.inferRule([{date:draft.dates[0],address:c.firstTarget.address},{date:draft.dates[1],address:c.secondTarget.address}]);
    const rule={...inferred,confirmation:core.prediction(inferred),dateAnchor:{address:c.dateHeader.address},labelAnchor:{address:c.label.address,expected:c.label.value}};
    const proof=await client.verifyTeaching({...draft.candidate,rules:{}},rule);
    draft.proof=proof;draft.previewToken=crypto.randomUUID();
    return {...proof,prediction:proof.rule.confirmation,previewToken:draft.previewToken,step:'confirm',message:'程序已选中第三个日期的预测位置，请检查后确认。'};
  }
  if(stage==='confirm') {
    if(!draft.proof||!request.previewToken||request.previewToken!==draft.previewToken)throw Error('请先查看第三个日期的预测位置');
    const selected=await client.captureSelection(config,draft.sheet);
    if(selected.address!==draft.proof.rule.confirmation.address)throw Error('当前选区与预测位置不一致，请重新查看预测位置，或重新示范');
    const proof=await client.verifyTeaching({...draft.candidate,rules:{}},draft.proof.rule);
    const updated=normalize({...draft.candidate,rules:{...config.rules,[draft.metric]:proof.rule}});
    teaching=null;
    return {config:updated,message:'已保存此项目的排列规则。其他项目仍沿用各自配置；填报前会再次校验日期和项目标志。'};
  }
  throw Error('不支持的示范步骤');
}
async function writeFailureObservation(error,config,source) {
  const tag=reasonCode=>({...(source?{source}:{}),...(reasonCode?{reasonCode}:{})});
  const auth=browser.authentication?.snapshot?.();
  if(auth?.authentication==='required'&&auth.authenticationSource==='server'&&!auth.authenticationStale)
    return {invalidation:'LoginExpired',...tag(auth.authenticationReason||'server-requires-login')};
  if(error.code==='LoginRequired'||error.connectionInvalidation==='LoginExpired')
    return {invalidation:'LoginExpired',...tag(error.reasonCode||'LoginDialogDetected')};
  const authenticated=auth?.authentication==='authenticated'&&auth.authenticationSource==='server'&&!auth.authenticationStale;
  const page=browser.page;
  try {
    const url=new URL(page?.url());
    if(url.origin+url.pathname.replace(/\/$/,'')===new URL(config.documentUrl).origin+new URL(config.documentUrl).pathname.replace(/\/$/,'')) {
      for(const frame of page.frames()) {
        if(frame.isDetached?.())continue;
        try {
          if(frame.url()!==page.url())continue;
          if(await frame.locator('[role="alert"]:visible,.permission-tips:visible,.permission-denied:visible')
            .filter({hasText:/无权访问|没有访问权限|申请访问|无权限查看/}).count()) {
            return authenticated
              ? {invalidation:'AccessDenied',...tag('AccessDenied')}
              : {diagnostic:'PageIncomplete',...tag('AuthenticationUnknown')};
          }
        } catch { continue; }
      }
    }
  } catch { /* A lost page is an incomplete observation. */ }
  if(/ERR_.*TIMED_OUT|timeout|timed out|超时/i.test(error.message))return {diagnostic:'Timeout',...tag('Timeout')};
  if(/net::ERR_/.test(error.message))return {diagnostic:'NetworkError',...tag('NetworkError')};
  if(['ControlUnavailable','AnchorContentPending','SessionClosed'].includes(error.code))
    return {diagnostic:error.code==='SessionClosed'?'Cancelled':'PageIncomplete',...tag(error.code)};
  return null;
}
async function dispatch(request,observe=()=>{}) {
  const {operation}=request;
  if(operation==='positionRecordCancel') {
    if(request.sessionId!==undefined && request.sessionId!==null && (typeof request.sessionId!=='string' || request.sessionId.length>100))
      throw Error('录制会话标识无效。');
    return positionRecorder.cancel('user',request.sessionId||null);
  }
  if(operation==='positionRecordStatus') {
    const res=await positionRecorder.status(request);
    if(res.state==='error' && res.errorCode==='LoginRequired' && observedRecorderLoginId!==res.sessionId) {
      observedRecorderLoginId=res.sessionId;
      observe({invalidation:'LoginExpired',source:'positionRecordStatus',reasonCode:'LoginDialogDetected'});
    }
    return res;
  }
  if(operation==='positionRecordAction')return positionRecorder.action(request);
  if(operation==='positionPreview' && request.clear===true)return positionRecorder.clearPreview();
  if(operation==='inspectRunTargets') {
    confirmation=null;teaching=null;siteValidation=null;sheetValidation=null;siteTestCell=null;
    const rawUrl=request.documentUrl||request.config?.documentUrl;
    try {
      return await preflightInspector.inspectRunTargets(request,observe);
    } catch(error) {
      observe(await writeFailureObservation(error,{documentUrl:rawUrl?documentUrl(rawUrl):undefined},'inspectRunTargets'));
      throw error;
    }
  }
  if(operation==='executeWritePlan') {
    confirmation=null;teaching=null;siteValidation=null;sheetValidation=null;siteTestCell=null;
    const rawUrl=request.documentUrl||request.config?.documentUrl;
    try {
      return await writeEngine.executeWritePlan(request,observe);
    } catch(error) {
      observe(await writeFailureObservation(error,{documentUrl:rawUrl?documentUrl(rawUrl):undefined},'executeWritePlan'));
      throw error;
    }
  }
  if(['sessionOpen','sessionClose','sessionClear','sessionLoginBegin','sessionLoginRefresh'].includes(operation)) {
    await positionRecorder.cancel('superseded');
    if(['sessionOpen','sessionClose','sessionClear','sessionLoginBegin','sessionLoginRefresh'].includes(operation)){confirmation=null;teaching=null;siteValidation=null;sheetValidation=null;siteTestCell=null;}
    const config={...request.config};
    if(config.documentUrl)config.documentUrl=documentUrl(config.documentUrl);
    const result=await session.run(operation,config);
    observe(await session.connectionObservation(result,operation));
    if(result.qrImage)qrTiming('worker-return');
    return result;
  }
  if(['sessionStatus','sessionVerify','sessionLoginStatus','sessionLoginCancel','sessionLoginConsent'].includes(operation)) {
    const config={...request.config};
    if(config.documentUrl)config.documentUrl=documentUrl(config.documentUrl);
    const result=await session.run(operation,config);
    observe(await session.connectionObservation(result,operation));
    if(result.qrImage)qrTiming('worker-return');
    return result;
  }
  if(operation.startsWith('site')) {
    await positionRecorder.cancel('superseded');
    confirmation=null;teaching=null;
    const tested=siteValidation;siteValidation=null;
    const config=normalize(request.config);
    const controls=site.normalizeControls(request.controls);
    const testTime=Date.now();
    const sheetTarget=()=>core.controlTestTarget({...config,webControls:controls,sheetReferenceName:controls.sheetTab?.sampleText},testTime);
    const proof=()=>JSON.stringify({controls,url:config.documentUrl,jobId:request.jobId,configSignature:request.configSignature,date:sheetTarget()?.date,testCell:siteTestCell?.target});
    const sheetProof=()=>JSON.stringify({binding:controls.sheetTab,url:config.documentUrl,jobId:request.jobId,configSignature:request.configSignature,date:sheetTarget()?.date});
    const cellProof=()=>JSON.stringify({sheet:sheetProof(),addressBox:controls.cellAddressBox});
    const sheetInvalid=()=>!sheetValidation || sheetValidation.proof!==sheetProof() || sheetValidation.expires<Date.now();
    const requireSheet=()=>({passed:false,sheetRequired:true,testCell:null,message:'Sheet 检验已失效，请先重新检验 Sheet。'});
    async function rememberTestCell() {
      siteTestCell=null;
      if(sheetInvalid())return {...requireSheet(),controls};
      try {
        const target=await site.captureTestCell(browser.page,controls,config.timeout*1000,sheetTarget().sheet);
        siteTestCell={target,proof:cellProof(),expires:Date.now()+600000};
        return {controls,testCell:target,message:'已读取临时测试格 '+target.sheet+'!'+target.address+'。仅用于控件检验，不保存为业务填写位置。'};
      } catch(error) {return {controls,passed:false,testCell:null,message:error.message};}
    }
    if(operation==='siteSave') {
      browser.requirePage(config);
      if(!tested || tested.token!==request.token || tested.proof!==proof() || tested.expires<Date.now())throw Error('控件测试已失效，请重新测试后保存。');
      await site.assertNoLogin(browser.page);
      for(const key of ['sheetTab','cellAddressBox','cellEditor'])await site.waitForControl(browser.page,controls[key],key,config.timeout*1000,{collectionOnly:key==='sheetTab',locationOnly:true});
      if(controls.saveStatus)await site.waitForControl(browser.page,controls.saveStatus,'saveStatus',config.timeout*1000);
      siteTestCell=null;sheetValidation=null;
      return {controls,message:'控件测试通过，可以保存。'};
    }
    if(operation==='siteOpen'){sheetValidation=null;siteTestCell=null;return browser.open(config);}
    browser.requirePage(config);
    if(operation==='sitePick') {
      if(request.key==='sheetTab'){sheetValidation=null;siteTestCell=null;}
      if(request.key==='cellAddressBox')siteTestCell=null;
      await site.assertNoLogin(browser.page);
      const binding=await site.recordControl(browser.page,request.key);
      controls[request.key]=site.normalizeControls({[request.key]:binding})[request.key];
      if(request.key==='cellAddressBox')return rememberTestCell();
      return {controls:site.normalizeControls(controls),count:binding.count,message:request.key==='sheetTab'?`已识别 ${binding.count} 个同类 Sheet 标签。`:request.key==='cellEditor'?'已录制内容编辑区。':request.key==='saveStatus'?'已录制保存状态位置。':'已录制单元格名称框。'};
    }
    if(operation==='siteCaptureCell')return rememberTestCell();
    if(operation==='siteTestSheet') {
      sheetValidation=null;siteTestCell=null;
      try {
        const steps=await site.testSheet(browser.page,controls,config.timeout*1000,sheetTarget());
        sheetValidation={proof:sheetProof(),expires:Date.now()+600000};
        return {steps,controls,testCell:null,passed:true,message:'Sheet 检验通过。请在该工作表中选一个可编辑的空白格，再录制名称框和编辑区。'};
      } catch(error) {
        return {steps:error.steps || [],controls,testCell:null,passed:false,message:error.message};
      }
    }
    if(operation==='siteTest') {
      if(sheetInvalid())return requireSheet();
      if(!siteTestCell || siteTestCell.proof!==cellProof() || siteTestCell.expires<Date.now())return {passed:false,testCell:null,message:'临时测试格尚未读取或已失效，请选择可编辑的空白格，再读取当前测试格。'};
      const steps=await site.testCellControls(browser.page,controls,config.timeout*1000,siteTestCell.target);
      const token=crypto.randomUUID();siteValidation={token,proof:proof(),expires:Date.now()+600000};
      return {steps,token,controls,message:`${steps.length} 项控件测试全部通过，可以保存。`};
    }
    throw Error('不支持的控件录制操作。');
  }
  siteValidation=null;sheetValidation=null;siteTestCell=null;
  const config=normalize(request.config);
  if(operation==='validate'){confirmation=null;teaching=null;return {config};}
  if(operation==='recognize'){confirmation=null;teaching=null;return client.recognize(config);}
  if(operation==='positionRecordStart') {
    confirmation=null;teaching=null;
    try {
      const res=await positionRecorder.start(config,request);
      await ensureAuthenticated(config,'positionRecordStart',observe);
      return res;
    } catch(error) {
      await positionRecorder.cancel('error');
      observe(await writeFailureObservation(error,config,'positionRecordStart'));
      throw error;
    }
  }
  if(operation==='positionPreview') {
    try {
      await ensureAuthenticated(config,'positionPreview',observe);
      return await readRetry(()=>positionRecorder.preview(config,request));
    } catch(error) {
      observe(await writeFailureObservation(error,config,'positionPreview'));
      throw error;
    }
  }
  if(operation==='teach'){await positionRecorder.cancel('superseded');return teach(request,config);}
  teaching=null;
  const plan=core.plan(config,request.date,request.values);
  if(operation==='background') {
    await positionRecorder.cancel('superseded');
    confirmation=null;
    if(browser.context&&!browser.headless)throw Object.assign(Error('人工网页正在使用，本次后台填报未开始。'),{code:'ManualSessionBusy',phase:'check'});
    try {
      let inspection;
      try {
        for(let attempt=1;;attempt++) {
          try {
            await browser.open(config,true);
            await ensureAuthenticated(config,'background',observe);
            inspection=await client.inspect(config,plan);
            if(!inspection.prewriteVerified||inspection.conflict)throw Error('后台检查未通过或目标格已有内容，本次未填写。');
            await verifyWrite(config,plan,observe,'background');
            break;
          } catch(error) {
            const transient=error.code==='AnchorContentPending' || (error.code==='ControlUnavailable'&&!error.ambiguous) || /net::ERR_(?:CONNECTION_RESET|CONNECTION_TIMED_OUT|NETWORK_CHANGED)/.test(error.message);
            if(attempt>=3||!transient)throw error;
            await new Promise(resolve=>setTimeout(resolve,attempt*1000));
          }
        }
      } catch(error) {error.phase='check';throw error;}
      // Never include write() in the retry scope, even when its first check fails.
      return await client.write(config,plan,inspection);
    } catch(error) {
      observe(await writeFailureObservation(error,config,'background'));
      throw error;
    } finally {await browser.close();}
  }
  if(operation==='inspect') {
    confirmation=null;
    let inspection;
    try {
      await ensureAuthenticated(config,'inspect',observe);
      inspection=await readRetry(()=>client.inspect(config,plan));
    }
    catch(error) {observe(await writeFailureObservation(error,config,'inspect'));throw error;}
    const token=inspection.prewriteVerified?crypto.randomUUID():null;
    if(token)confirmation={token,signature:signature(config,plan,request.jobId),expires:Date.now()+120000,inspection};
    return {...inspection,date:plan.date,token,message:inspection.conflict?'目标格已有内容，请检查；不会覆盖。':'位置与空值检查通过，请确认本次数据后填报。'};
  }
  if(operation==='write') {
    await positionRecorder.cancel('superseded');
    const saved=confirmation;confirmation=null;
    if(!saved||saved.token!==request.token||saved.expires<Date.now()||saved.signature!==signature(config,plan,request.jobId))throw Error('预览已失效，请重新检查本次数据。');
    await verifyWrite(config,plan,observe,'write');
    try {return await client.write(config,plan,saved.inspection);}
    catch(error) {observe(await writeFailureObservation(error,config,'write'));throw error;}
  }
  throw Error('不支持的填报操作。');
}
async function main() {
  const input=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
  let closing,ended=false,inFlight=0;
  browser.onContextClosed=()=>{if(!ended&&inFlight===0&&!browser.context&&!browser.launching)input.close();};
  // EOF must also interrupt an in-flight navigation, not wait for its timeout first.
  input.once('close',()=>{
    ended=true;
    const exitGuard=setTimeout(()=>process.exit(0),5000);
    exitGuard.unref?.();
    closing=positionRecorder.cancel('shutdown').catch(()=>{}).then(()=>browser.close()).finally(()=>clearTimeout(exitGuard));
    closing.catch(()=>{});
  });
  process.stdout.once('error',()=>input.close());
  const respond=value=>{if(!ended&&!process.stdout.destroyed)process.stdout.write(JSON.stringify(value)+'\n');};
  try {
    for await(const line of input) {
      if(ended)break;
      let connection;
      const observe=value=>{if(value)connection={...connection,...value};};
      inFlight++;
      try {respond({ok:true,data:await dispatch(JSON.parse(line),observe),connection,browserOpen:!!browser.context,browserHeadless:browser.context?!!browser.headless:null});}
      catch(error){respond({ok:false,...explainError(error),connection,phase:error.phase||null,completed:error.completed||[],uncertainAddress:error.uncertainAddress||null,browserOpen:!!browser.context,browserHeadless:browser.context?!!browser.headless:null});}
      finally {inFlight--;}
    }
  } finally {if(closing)await closing;else {await positionRecorder.cancel('shutdown').catch(()=>{});await browser.close();}}
}
if(require.main===module)main().catch(()=>process.exitCode=1);
module.exports={normalize,readRetry,dispatch};
