'use strict';
const {chromium}=require('playwright');
const {TencentAuthentication}=require('./authentication.cjs');
const {TencentPermissions}=require('./permissions.cjs');

const parseIntParam=value=>{if(value===null||value===undefined||value==='')return null;const n=Number(value);return Number.isInteger(n)&&n>=0?n:null;};
const parseSignedIntParam=value=>{if(value===null||value===undefined||value==='')return null;const n=Number(value);return Number.isInteger(n)?n:null;};
const parseSheetChunkMeta=request=>{try{const u=new URL(request.url());if(u.hostname!=='docs.qq.com')return null;const isOpenDoc=u.pathname.includes('/dop-api/opendoc'),isGetSheet=u.pathname.includes('/dop-api/get/sheet');if(!isOpenDoc&&!isGetSheet)return null;let postParams=null;try{const post=typeof request.postData==='function'?request.postData():null;if(post)postParams=new URLSearchParams(post);}catch{}const readParam=(...keys)=>{for(const key of keys){const v=u.searchParams.get(key)??postParams?.get(key);if(v!==null&&v!==undefined&&v!=='')return v;}return null;};const sheetId=isOpenDoc?readParam('tab','subId','sub_id','sheetId','sheet_id'):readParam('subId','sub_id','sheetId','sheet_id','tab');const blockStartRow=parseIntParam(readParam('block_start_row')),blockEndRow=parseIntParam(readParam('block_end_row')),blockStartCol=parseIntParam(readParam('block_start_col')),blockEndCol=parseIntParam(readParam('block_end_col')),endRowParam=parseSignedIntParam(readParam('endrow'));return {isOpenDoc,sheetId,blockStartRow,blockEndRow,blockStartCol,blockEndCol,isFullSheet:!isOpenDoc&&blockStartCol===null&&blockEndCol===null&&blockStartRow===null&&blockEndRow===null&&endRowParam===-1};}catch{return null;}};

// One owner for the dedicated profile; clients borrow its page and never reopen it on errors.
class TencentDocsBrowser {
  constructor(profile,{headless=false,viewport,args=[]}={}) {this.profile=profile;this.options={headless,viewport,args};this.context=null;this.page=null;this.documentUrl=null;this.generation=0;this.pageGeneration=0;this.authentication=null;this.permissions=null;this.sheetChunks=null;this.cloudSaves=null;this.onContextClosed=null;}
  adoptPage(page) {
    if(this.page===page)return;
    this.unwatchPage?.();this.page=page;++this.pageGeneration;this.permissions?.reset();
    const inFlight=new Set(),inFlightBySheet=new Map(),coveredRectsBySheet=new Map(),fullSheetBySheet=new Set(),unattributedOpenDocRects=[],chunkRequests=new WeakMap();
    let lastActivityAt=0,hasAnyRecord=false;
    const addRect=(list,rect)=>{if(!list.some(r=>r.startRow===rect.startRow&&r.endRow===rect.endRow&&r.startCol===rect.startCol&&r.endCol===rect.endCol))list.push(rect);};
    const chunkTracker={
      reset(){inFlight.clear();inFlightBySheet.clear();coveredRectsBySheet.clear();fullSheetBySheet.clear();unattributedOpenDocRects.length=0;lastActivityAt=0;hasAnyRecord=false;},
      snapshot(sheetId){
        const sid=typeof sheetId==='string'&&sheetId?sheetId:null;
        const rects=sid?coveredRectsBySheet.get(sid):null;
        const fullSheetLoaded=sid?fullSheetBySheet.has(sid):false;
        return {
          inFlightCount:inFlight.size,
          sheetInFlightCount:sid?(inFlightBySheet.get(sid)?.size??0):0,
          hasSheetRecord:Boolean(fullSheetLoaded||(rects&&rects.length>0)),
          hasAnyRecord,
          fullSheetLoaded,
          coveredRects:rects?rects.map(r=>({...r})):[],
          unattributedOpenDocRects:unattributedOpenDocRects.map(r=>({...r})),
          lastActivityAt,
        };
      },
    };
    this.sheetChunks=chunkTracker;
    const inFlightSaves=new Set(),saveRequests=new WeakMap(),inFlightNavigations=new Set();
    let completedSaveCount=0,failedSaveCount=0,lastCompletedAt=0,lastFailedAt=0;
    const isSaveRequest=request=>{try{if(request.method?.()!=='POST')return false;const pathname=new URL(request.url()).pathname;if(!pathname.includes('/websocket/save'))return false;let framePage=null;try{framePage=request.frame?.()?.page?.()??null;}catch{framePage=null;}if(framePage)return framePage===page;const pages=typeof this.context?.pages==='function'?this.context.pages():null;return this.page===page&&(!pages||pages.length<=1);}catch{return false;}};
    const saveTracker={
      reset(){inFlightSaves.clear();completedSaveCount=0;failedSaveCount=0;lastCompletedAt=0;lastFailedAt=0;},
      snapshot:()=>({inFlightSaveCount:inFlightSaves.size,completedSaveCount,failedSaveCount,lastCompletedAt,lastFailedAt,pageGeneration:this.pageGeneration}),
    };
    this.cloudSaves=saveTracker;
    this.hasInFlightNavigation=()=>inFlightNavigations.size>0;
    const invalidate=()=>{++this.pageGeneration;this.permissions?.reset();chunkTracker.reset();saveTracker.reset();inFlightNavigations.clear();};
    const relevant=new WeakSet(),navigating=new WeakSet(),locations=new WeakMap();
    const frameIdentity=frame=>{try{const u=new URL(frame.url());return u.origin+u.pathname;}catch{return null;}};
    const documentFrame=frame=>{try{const u=new URL(frame.url()),target=new URL(this.documentUrl||page.url());return frame===page.mainFrame?.()||(u.origin===target.origin&&u.pathname===target.pathname);}catch{return frame===page.mainFrame?.();}};
    const frameChanged=frame=>{if(documentFrame(frame)||relevant.has(frame)){
      relevant.add(frame);const current=frameIdentity(frame);
      if(navigating.has(frame))navigating.delete(frame);else if(locations.get(frame)!==current)invalidate();
      locations.set(frame,current);
    }};
    const frameDetached=frame=>{if(documentFrame(frame)||relevant.has(frame))invalidate();};
    // Ignore unrelated login/telemetry subframes; invalidate the actual document realm only.
    page.on?.('framenavigated',frameChanged);page.on?.('framedetached',frameDetached);page.on?.('close',invalidate);
    const navigation=request=>{try{const frame=request.frame();if(request.isNavigationRequest()&&frame.page()===page&&documentFrame(frame)){navigating.add(frame);invalidate();inFlightNavigations.add(request);}}catch{}};
    const endNavigation=request=>{inFlightNavigations.delete(request);};
    const onChunkRequest=request=>{try{if(request.frame?.()?.page?.()!==page)return;const meta=parseSheetChunkMeta(request);if(!meta)return;const entry={...meta,status:null,pageGeneration:this.pageGeneration};chunkRequests.set(request,entry);inFlight.add(request);if(meta.sheetId){let set=inFlightBySheet.get(meta.sheetId);if(!set){set=new Set();inFlightBySheet.set(meta.sheetId,set);}set.add(request);}lastActivityAt=Date.now();}catch{}};
    const onChunkResponse=response=>{try{const req=response.request?.();const entry=req?chunkRequests.get(req):null;if(!entry)return;entry.status=typeof response.status==='function'?response.status():null;}catch{}};
    const releaseChunk=request=>{const entry=chunkRequests.get(request);if(!entry)return null;chunkRequests.delete(request);inFlight.delete(request);if(entry.sheetId)inFlightBySheet.get(entry.sheetId)?.delete(request);lastActivityAt=Date.now();return entry;};
    const onChunkFinished=request=>{try{endNavigation(request);const entry=releaseChunk(request);if(!entry||entry.status!==200||entry.pageGeneration!==this.pageGeneration)return;if(entry.isFullSheet&&entry.sheetId){fullSheetBySheet.add(entry.sheetId);hasAnyRecord=true;return;}if(Number.isInteger(entry.blockStartCol)&&Number.isInteger(entry.blockEndCol)){const rect={startRow:entry.blockStartRow??0,endRow:entry.blockEndRow??Number.MAX_SAFE_INTEGER,startCol:entry.blockStartCol,endCol:entry.blockEndCol};if(entry.sheetId){let list=coveredRectsBySheet.get(entry.sheetId);if(!list){list=[];coveredRectsBySheet.set(entry.sheetId,list);}addRect(list,rect);hasAnyRecord=true;}else if(entry.isOpenDoc){addRect(unattributedOpenDocRects,rect);hasAnyRecord=true;}}}catch{}};
    const onChunkFailed=request=>{try{endNavigation(request);releaseChunk(request);}catch{}};
    const onSaveRequest=request=>{try{if(!isSaveRequest(request))return;const entry={status:null,pageGeneration:this.pageGeneration};saveRequests.set(request,entry);inFlightSaves.add(request);}catch{}};
    const onSaveResponse=response=>{try{const req=response.request?.();const entry=req?saveRequests.get(req):null;if(!entry)return;entry.status=typeof response.status==='function'?response.status():null;}catch{}};
    const releaseSave=request=>{const entry=saveRequests.get(request);if(!entry)return null;saveRequests.delete(request);inFlightSaves.delete(request);return entry;};
    const onSaveFinished=request=>{try{const entry=releaseSave(request);if(!entry||entry.pageGeneration!==this.pageGeneration)return;if(entry.status===200){++completedSaveCount;lastCompletedAt=Date.now();}else{++failedSaveCount;lastFailedAt=Date.now();}}catch{}};
    const onSaveFailed=request=>{try{const entry=releaseSave(request);if(!entry||entry.pageGeneration!==this.pageGeneration)return;++failedSaveCount;lastFailedAt=Date.now();}catch{}};
    this.context?.on?.('request',navigation);this.context?.on?.('request',onChunkRequest);this.context?.on?.('response',onChunkResponse);this.context?.on?.('requestfinished',onChunkFinished);this.context?.on?.('requestfailed',onChunkFailed);
    this.context?.on?.('request',onSaveRequest);this.context?.on?.('response',onSaveResponse);this.context?.on?.('requestfinished',onSaveFinished);this.context?.on?.('requestfailed',onSaveFailed);
    this.unwatchPage=()=>{page.off?.('framenavigated',frameChanged);page.off?.('framedetached',frameDetached);page.off?.('close',invalidate);this.context?.off?.('request',navigation);this.context?.off?.('request',onChunkRequest);this.context?.off?.('response',onChunkResponse);this.context?.off?.('requestfinished',onChunkFinished);this.context?.off?.('requestfailed',onChunkFailed);this.context?.off?.('request',onSaveRequest);this.context?.off?.('response',onSaveResponse);this.context?.off?.('requestfinished',onSaveFinished);this.context?.off?.('requestfailed',onSaveFailed);};
  }
  checkGeneration(value) {
    if(value!==this.generation)throw Object.assign(Error('浏览器会话已结束。'),{code:'SessionClosed'});
  }
  async ensureContext(headless=true) {
    const {viewport={width:1440,height:1000},args}=this.options;
    // Only the existing local-test proxy switch is accepted; profile/channel stay owned here.
    if(typeof headless!=='boolean'||!Array.isArray(args)||args.some(arg=>arg!=='--no-proxy-server'))
      throw Error('不支持的浏览器运行模式或启动参数。');
    if(this.closing)await this.closing;
    if(this.context)return this.context;
    if(this.launching){await this.launching;return this.context;}
    const generation=++this.generation;
    if(!this.context) {
      this.headless=headless;
      let context;
      try {
        this.launching=chromium.launchPersistentContext(this.profile,{channel:'msedge',headless,viewport:headless?viewport:null,args,timeout:12000});
        context=await this.launching;
      }
      catch(error){
        const busy=/ProcessSingleton|SingletonLock|exitCode=21|profile.*(?:in use|used)|user data directory.*in use/i.test(error.message);
        const failure=Error(busy?'专用浏览器配置正被其他进程使用，请先结束该会话。':'无法打开专用 Edge 浏览器，请确认 Edge 已安装并重试。',{cause:error});
        failure.code=busy?'ProfileBusy':'BrowserUnavailable';throw failure;
      }
      finally {this.launching=null;}
      if(generation!==this.generation){await context.close();this.checkGeneration(generation);}
      this.context=context;
      this.authentication=new TencentAuthentication(context);
      this.permissions=new TencentPermissions(this);
      context.on('close',()=>{if(this.context===context){this.unwatchPage?.();this.sheetChunks=null;this.cloudSaves=null;this.hasInFlightNavigation=null;this.permissions?.dispose();this.permissions=null;this.authentication?.dispose();this.authentication=null;this.context=null;this.page=null;this.documentUrl=null;++this.generation;++this.pageGeneration;this.onContextClosed?.();}});
    }
    return this.context;
  }
  // Only an explicit manual open / existing write flow may change browser mode.
  async open(config,headless=this.options.headless??false) {
    if(this.context&&this.headless!==headless)await this.close();
    const context=await this.ensureContext(headless),generation=this.generation;
    const page=this.page&&!this.page.isClosed()?this.page:context.pages()[0]||await context.newPage();
    this.checkGeneration(generation);
    this.adoptPage(page);
    page.setDefaultTimeout(config.timeout*1000);
    try {
      await page.goto(config.documentUrl,{waitUntil:'domcontentloaded'});
      if(!headless)await page.bringToFront();
    } catch(error) {
      this.checkGeneration(generation);
      if(page.isClosed()||this.context!==context)throw Object.assign(Error('浏览器会话已结束。'),{code:'SessionClosed'});
      throw error;
    }
    this.checkGeneration(generation);
    if(page.isClosed()||this.context!==context)throw Object.assign(Error('浏览器会话已结束。'),{code:'SessionClosed'});
    this.documentUrl=config.documentUrl;
    return {message:'已打开专用浏览器。完成登录后，请验证登录与文档访问状态。'};
  }
  async backgroundPage(config,{waitUntil='domcontentloaded',reload=false}={}) {
    const context=await this.ensureContext(true),generation=this.generation;
    if(!this.headless) {
      const page=this.page;
      if(page&&!page.isClosed()&&this.documentUrl===config.documentUrl)return page;
      throw Object.assign(Error('当前有人工网页正在使用，后台检测不会切换该页面。'),{code:'ManualSessionBusy'});
    }
    const page=this.page&&!this.page.isClosed()?this.page:context.pages()[0]||await context.newPage();
    this.adoptPage(page);page.setDefaultTimeout(Math.min(config.timeout||15,15)*1000);
    let matches=false;
    try {const actual=new URL(page.url()),expected=new URL(config.documentUrl);matches=actual.origin===expected.origin&&actual.pathname===expected.pathname;}catch{}
    if(this.documentUrl!==config.documentUrl||!matches) {
      await page.goto(config.documentUrl,{waitUntil,timeout:Math.min(config.timeout||15,15)*1000});
      this.checkGeneration(generation);this.documentUrl=config.documentUrl;
    } else if(reload)await page.reload({waitUntil,timeout:Math.min(config.timeout||15,15)*1000});
    this.checkGeneration(generation);
    return page;
  }
  requirePage(config) {
    if(!this.page||this.page.isClosed())throw Error('请先打开文档并扫码登录。');
    if(this.documentUrl!==config.documentUrl)throw Error('文档链接已变更，请重新打开文档。');
    const expected=new URL(config.documentUrl),actual=new URL(this.page.url());
    if(actual.origin!==expected.origin||actual.pathname!==expected.pathname)throw Error('当前不在目标文档，请完成登录后重新打开文档。');
    this.page.setDefaultTimeout(config.timeout*1000);
  }
  async close(){
    ++this.generation;
    ++this.pageGeneration;this.sheetChunks=null;this.cloudSaves=null;this.hasInFlightNavigation=null;this.permissions?.dispose();
    this.authentication?.dispose();
    if(this.closing)return this.closing;
    const context=this.context,launching=this.launching;
    this.closing=(async()=>{
      if(context)await context.close();
      const started=await launching?.catch(()=>null);
      if(started&&started!==context)await started.close();
    })();
    try {await this.closing;} finally {this.closing=null;}
  }
}
module.exports={TencentDocsBrowser};
