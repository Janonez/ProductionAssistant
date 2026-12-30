import{c as n,x as y}from"./index-lhJxwlkg.js";/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const g=n("ArrowLeft",[["path",{d:"m12 19-7-7 7-7",key:"1l729n"}],["path",{d:"M19 12H5",key:"x3x0zl"}]]),c=new Map;function d(i,a,s=!1){const r=JSON.stringify([i,a]),l=`daily-field-cache-v1:${r}`;let t=s?void 0:c.get(r);if(!t&&!s)try{const e=JSON.parse(localStorage.getItem(l)||"null");e&&Array.isArray(e.metrics)&&e.metrics.every(o=>o&&typeof o.id=="string"&&typeof o.name=="string")&&(t=Promise.resolve(e),c.set(r,t))}catch{}return t||(t=y("daily.getProperties",{id:i,sourceId:a}).then(e=>{try{localStorage.setItem(l,JSON.stringify(e))}catch{}return e}).catch(e=>{throw c.delete(r),e}),c.set(r,t)),t}function h(i=!1){if(c.clear(),i)try{Object.keys(localStorage).filter(a=>a.startsWith("daily-field-cache-v1:")).forEach(a=>localStorage.removeItem(a))}catch{}}export{g as A,h as c,d as g};
