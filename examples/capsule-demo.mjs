/** Browser-only Capsule demonstration. Reuses catalog.mjs (the CLI benchmark
 * fixture) and its executable values; estimates and actual scheduling are from
 * the SDK, not hardcoded benchmark numbers. Shared-link virtual simulation. */
import { PulseScheduler } from '../src/scheduler.mjs';
import { compileCapsule } from '../src/capsule.mjs';
import { verifyEquivalent } from '../src/verify.mjs';
import { catalogSpecs, catalogTasks, ACTION_READY, expectedFirstAction } from './catalog.mjs';

// Same declared parameters as bench/capsule-benchmark.mjs. They are hypotheses
// for a server-side aggregate and a developer-defined code split, not facts
// about the real TEZAM backend or its bundles.
const NETWORKS = Object.freeze({ good:{name:'good',rttMs:40,downKbps:20000,jitter:.15}, '4g':{name:'slow-4g-model',rttMs:300,downKbps:1600,jitter:.2}, '2g':{name:'2g-model',rttMs:450,downKbps:250,jitter:.28} });
const AGGREGATE = Object.freeze(['tenant','auth','route','catalog','price-availability','permissions']);
const AGGREGATE_BYTES = 33600, AGGREGATE_MS = 228, EXPENSIVE_MS = 20000, CONCURRENCY = 4, SEED = 1;
const ASSETS = new Set(['shell','runtime','runtime-deferred','styles','hero-image','product-image-1','product-image-2','product-image-3']);
const splitSpecs = () => [...catalogSpecs.map(s=>s.id==='runtime'?{...s,bytes:32000,serverMs:5}:s),{id:'runtime-deferred',deps:[ACTION_READY],priority:'background',bytes:96000,serverMs:15,value:()=>({loaded:true})}];
const names = {shell:'Оболочка',tenant:'Тенант',auth:'Статус доступа',runtime:'Ядро JS',styles:'Стили',route:'Маршрут',catalog:'Каталог','price-availability':'Цены и наличие',permissions:'Права','first-action':'Действие готово',categories:'Категории','hero-image':'Баннер','product-image-1':'Фото 1','product-image-2':'Фото 2','product-image-3':'Фото 3',recommendations:'Рекомендации','social-proof':'Отзывы','loyalty-module':'Лояльность','booking-module':'Запись','profile-summary':'Профиль','runtime-deferred':'Доп. JS 96 КБ','pulse.capsule.bundle:catalog-aggregate':'Пакет 6 чтений'};
const label = id => names[id] ?? id;
const numeric = n => Number(n).toLocaleString('ru-RU',{maximumFractionDigits:1});
const fmtTime = n=>`${(n/1000).toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2})} с`;
const fmtBytes = n=>`${numeric(n/1000)} КБ`;
const totalPayload = catalogSpecs.reduce((sum,s)=>sum+s.bytes,0);
const originalIDs = catalogSpecs.map(s=>s.id);
function unit(seed,id) { let h=(seed^2166136261)>>>0;for(const c of id)h=Math.imul(h^c.charCodeAt(0),16777619)>>>0;h^=h>>>16;h=Math.imul(h,0x7feb352d)>>>0;h^=h>>>15;return (h>>>0)/4294967296; }
class VirtualLink {
  constructor(profile) { this.profile=profile;this.time=0;this.pending=[];this.rate=profile.downKbps/8;this.issued=0;this.completed=0;this.delivered=0;this.ready=null; }
  now=()=>this.time;
  estimate(spec){return (spec.bytes?this.profile.rttMs+spec.bytes/this.rate:0)+spec.serverMs;}
  request(spec){if(spec.bytes)this.issued++;const delay=((spec.bytes?this.profile.rttMs:0)+spec.serverMs)*(1+(2*unit(SEED,spec.id)-1)*this.profile.jitter);return new Promise(resolve=>this.pending.push({readyAt:this.time+delay,remaining:spec.bytes,network:Boolean(spec.bytes),transferring:false,resolve}));}
  markReady(value){if(this.ready)throw new Error('Duplicate readiness');if(!verifyEquivalent(expectedFirstAction,value).ok)throw new Error('Unexpected first action');this.ready={readyMs:this.time,bytes:Math.round(this.delivered),requests:this.issued};}
  advance(){if(!this.pending.length)return false;const epsilon=1e-7,active=this.pending.filter(p=>p.transferring);let next=Infinity;for(const p of this.pending)if(!p.transferring)next=Math.min(next,p.readyAt);if(active.length){const share=this.rate/active.length;for(const p of active)next=Math.min(next,this.time+p.remaining/share);const delta=Math.max(0,next-this.time);for(const p of active){const delivered=Math.min(p.remaining,delta*share);p.remaining-=delivered;this.delivered+=delivered;}}this.time=Math.max(this.time,next);let keep=[],done=[];for(const p of this.pending){if(!p.transferring&&p.readyAt<=this.time+epsilon)p.transferring=true;if(p.transferring&&p.remaining<=epsilon){this.delivered+=p.remaining;p.remaining=0;if(p.network)this.completed++;done.push(p);}else keep.push(p);}this.pending=keep;for(const p of done)p.resolve();return true;}
  metrics(){if(!this.ready||this.issued!==this.completed||Math.round(this.delivered)!==totalPayload)throw new Error('Invalid simulation accounting');return {...this.ready,totalMs:this.time,totalRequests:this.issued,totalBytes:Math.round(this.delivered)};}
}
function declare(link,specs){return catalogTasks(link,specs).map((task,i)=>({...task,effect:ASSETS.has(task.id)?'asset':specs[i].bytes?'read':'local',bytes:specs[i].bytes,serverMs:specs[i].serverMs}));}
function aggregateRun(link,specs,computeMs){const byId=new Map(specs.map(s=>[s.id,s]));return async({signal,results})=>{if(signal?.aborted)throw signal.reason??new Error('aborted');await link.request({id:'authorized-catalog-capsule',bytes:AGGREGATE_BYTES,serverMs:computeMs});if(signal?.aborted)throw signal.reason??new Error('aborted');const built=new Map(results);for(const id of AGGREGATE){const spec=byId.get(id);built.set(id,spec.value(new Map(spec.deps.map(dep=>[dep,built.get(dep)]))));if(id==='auth'&&built.get(id).authorized!==true)throw new Error('Aggregate not authorized');}return Object.fromEntries(AGGREGATE.map(id=>[id,built.get(id)]));};}
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
async function execute(link,tasks){let finished=false,output,failure;const scheduler=new PulseScheduler({concurrency:CONCURRENCY,strictReadiness:true,clock:link.now});const done=scheduler.run(tasks).then(value=>{output=value;finished=true;},error=>{failure=error;finished=true;});for(let i=0;!finished;i++){await tick();if(finished)break;if(i>10000||!link.advance())throw new Error('Virtual execution stalled');}await done;if(failure)throw failure;return {metrics:link.metrics(),results:output.results};}
function projectOriginal(results){return Object.fromEntries(originalIDs.map(id=>{if(!results.has(id))throw new Error(`Missing fixture result ${id}`);return [id,results.get(id)];}));}
const $=id=>document.getElementById(id);
const profileEl=$('profile'),bundleEl=$('bundle'),runEl=$('run');
function status(text,state=''){let dot=document.createElement('i');dot.className=`dot ${state}`;dot.setAttribute('aria-hidden','true');$('status').replaceChildren(dot,document.createTextNode(text));}
function showProfile(){const p=NETWORKS[profileEl.value];const strong=document.createElement('strong');strong.textContent=`${p.rttMs} мс RTT · ${numeric(p.downKbps)} кбит/с`;$('profile-info').replaceChildren(strong,document.createTextNode(`4 потока, один общий канал, seed ${SEED}`));}
function tag(id,klass=''){const e=document.createElement('span');e.className=`tag ${klass}`;e.textContent=label(id);e.title=id;return e;}
function taskItem(task,critical,bundle){const e=document.createElement('li');e.className=`task ${bundle?'bundle':critical?'critical':'deferred'}`;const title=document.createElement('strong'),meta=document.createElement('small');title.textContent=label(task.id);meta.textContent=`${task.bytes?fmtBytes(task.bytes):'локально'} · ${task.deps?.length?task.deps.map(label).join(' → '):'без зависимостей'}`;e.append(title,meta);return e;}
function updateCard(id,metrics,tasks,criticalIds,selected,scale){const card=$(id);card.querySelector('[data-metric="ready"]').textContent=fmtTime(metrics.readyMs);card.querySelector('[data-metric="bytes"]').textContent=fmtBytes(metrics.bytes);card.querySelector('[data-metric="requests"]').textContent=String(metrics.requests);card.querySelector('[data-total]').textContent=`Все фазы: ${fmtTime(metrics.totalMs)} · ${metrics.totalRequests} запр.`;const first=100*metrics.readyMs/scale;const second=100*(metrics.totalMs-metrics.readyMs)/scale;card.querySelector('.actionbar').style.width=`${first}%`;const remaining=card.querySelector('.remainingbar');remaining.style.left=`${first}%`;remaining.style.width=`${second}%`;card.querySelector('[data-tasks]').replaceChildren(...tasks.map(task=>taskItem(task,criticalIds.has(task.id),selected&&task.id.startsWith('pulse.capsule.bundle:'))));}
function closure(tasks,target){const by=new Map(tasks.map(t=>[t.id,t])),ids=new Set();function visit(id){if(ids.has(id))return;ids.add(id);const t=by.get(id);if(!t)throw new Error('Missing graph task');for(const dep of t.deps??[])visit(dep);}visit(target);return ids;}
function renderPlan(compiled,selected,crit){const ids=compiled.manifest.criticalIds,deferred=compiled.manifest.deferredIds;$('critical').replaceChildren(...ids.map(id=>tag(id)));$('deferred').replaceChildren(...deferred.map(id=>tag(id,'defer')));$('plan-summary').textContent=`${ids.length} критических зависимостей, ${deferred.length} отложенных. Компилятор сравнил план: ${fmtTime(compiled.estimates.baselineMs)} → ${fmtTime(compiled.estimates.selectedMs)} (расчётная модель, не измерение выполнения).`;$('selected-bundle').textContent=selected?`Выбран catalog-aggregate: ${AGGREGATE.length} объявленных чтений → один вызов ${fmtBytes(AGGREGATE_BYTES)}. Исходные ID доступны как локальные результаты пакета.`:`Fallback: пакет не выбран. ${bundleEl.value==='fallback'?`Предложенный альтернативный пакет требует ${numeric(EXPENSIVE_MS/1000)} с серверных вычислений и проигрывает локальному плану.`:'Компилятор не нашёл экономии в текущей модели.'} Обычные чтения сохранены.`;$('deferred-note').textContent=`Разделение runtime: 128 КБ → 32 КБ критических + 96 КБ фоновых. Все отложенные задачи выполняются после готовности; скрытого исключения данных нет.`;}
let running=false;
async function run(){if(running)return;running=true;runEl.disabled=true;profileEl.disabled=true;bundleEl.disabled=true;showProfile();status('Компилирую и исполняю два графа…','busy');$('invariant').textContent='○ Сравниваем исходные результаты';$('invariant').className='';$('gain').textContent='—';$('gain-note').textContent='Расчёт виртуальной сети…';try{
  const profile=NETWORKS[profileEl.value],baselineLink=new VirtualLink(profile),capsLink=new VirtualLink(profile),baseTasks=declare(baselineLink,catalogSpecs),specs=splitSpecs(),expensive=bundleEl.value==='fallback';
  const computeMs=expensive?EXPENSIVE_MS:AGGREGATE_MS;
  const compiled=compileCapsule({tasks:declare(capsLink,specs),targets:[ACTION_READY],network:{rttMs:profile.rttMs,downKbps:profile.downKbps},concurrency:CONCURRENCY,bundles:[{id:'catalog-aggregate',members:[...AGGREGATE],bytes:AGGREGATE_BYTES,serverMs:computeMs,run:aggregateRun(capsLink,specs,computeMs)}]});
  const selected=compiled.selectedBundles.includes('catalog-aggregate');
  if(expensive&&selected)throw new Error('Expensive candidate unexpectedly selected');
  const [base,caps]=await Promise.all([execute(baselineLink,baseTasks),execute(capsLink,compiled.tasks)]);
  const ref=projectOriginal(base.results),result=projectOriginal(caps.results);
  const equivalent=verifyEquivalent(ref,result,{policy:value=>value.auth.authorized===true&&value.permissions.addToCart===true&&value[ACTION_READY].enabled===true&&value.tenant.slug==='fixture-shop'}).ok&&caps.results.get('runtime-deferred')?.loaded===true;
  if(!equivalent)throw new Error('Original output or policy differs');
  const scale=Math.max(base.metrics.totalMs,caps.metrics.totalMs),capsCrit=closure(compiled.tasks,ACTION_READY);
  updateCard('strict',base.metrics,baseTasks,closure(baseTasks,ACTION_READY),false,scale);updateCard('capsule',caps.metrics,compiled.tasks,capsCrit,selected,scale);
  $('route').textContent=selected?'Пакет выбран':'Fallback · без пакета';renderPlan(compiled,selected,capsCrit);
  const ratio=base.metrics.readyMs/caps.metrics.readyMs,$gain=$('gain'),delta=(1-1/ratio)*100;
  $gain.textContent=ratio>1?`${ratio.toFixed(2).replace('.',',')}× быстрее`:ratio<1?'Преимущества нет':'Одинаково';
  $('gain-note').textContent=`${delta>=0?'−':'+'}${Math.abs(delta).toFixed(1).replace('.',',')}% времени относительно Pulse Strict. Одна моделируемая пара запусков.`;
  $('invariant').textContent=`✓ Исходные результаты совпали · ${fmtBytes(totalPayload)} в каждом режиме`; $('invariant').className='valid';status('Два графа завершены, все исходные ID проверены','good');
}catch(error){status('Ошибка расчёта','bad');$('invariant').textContent='✕ Сравнение не подтверждено';$('invariant').className='invalid';$('gain').textContent='—';$('gain-note').textContent='Нельзя сравнить результаты этого запуска.';console.warn('Capsule demo failed',error?.name, error?.message);}finally{running=false;runEl.disabled=false;profileEl.disabled=false;bundleEl.disabled=false;}}
profileEl.addEventListener('change',showProfile);bundleEl.addEventListener('change',()=>{});runEl.addEventListener('click',run);showProfile();requestAnimationFrame(run);
