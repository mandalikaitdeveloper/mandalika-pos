import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { usePolledQuery, type PolledQuery } from '../src/hooks/usePolledQuery'
import { fetchAllPages } from '../../../packages/api/src/pagination'
import { ApiError } from '@mandalika/api'

// Real React/DOM and production hook; only request completion and interval firing are controlled.
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let selectedScenario: string | undefined
const results: { name: string; passed: boolean; error?: string }[] = []
const equal = (actual: unknown, expected: unknown) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${JSON.stringify(actual)} != ${JSON.stringify(expected)}`)
}
function deferred<T>() {
  let resolve!: (v: T) => void, reject!: (e: Error) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
async function test(name: string, scenario: (h: Awaited<ReturnType<typeof harness>>) => Promise<void>) {
  if (selectedScenario && name !== selectedScenario) return
  const h = await harness()
  try { await scenario(h); results.push({name, passed:true}) }
  catch(e) { results.push({name, passed:false, error:String(e)}) }
  finally { await h.cleanup() }
}
async function harness() {
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  const intervals: (() => void)[] = []
  const originalSet = window.setInterval, originalClear = window.clearInterval
  window.setInterval = ((fn: () => void) => { intervals.push(fn); return intervals.length }) as typeof window.setInterval
  window.clearInterval = (() => {}) as typeof window.clearInterval
  let current!: PolledQuery<unknown>, renders = 0, mounted = true
  const requests: ReturnType<typeof deferred<unknown>>[] = []
  const fetcher = () => { const d=deferred<unknown>(); requests.push(d); return d.promise }
  function Probe({scope, load, every, retryFast}: {scope:string; load:()=>Promise<unknown>; every?:number; retryFast?:boolean}) {
    current = usePolledQuery(load, [scope], every, { retryFast }); renders++
    return <output>{JSON.stringify({data:current.data,error:current.error,loading:current.loading})}</output>
  }
  const render = async (scope:string, load=fetcher, slow:{every?:number;retryFast?:boolean}={}) => { await act(async()=>root.render(<Probe scope={scope} load={load} {...slow}/>)) }
  const state = () => ({data:current.data,error:current.error,loading:current.loading})
  const settle = async (i:number, value:unknown, fail=false) => { await act(async()=>{ if(fail)requests[i].reject(value instanceof Error?value:new Error(String(value)));else requests[i].resolve(value) }) }
  const poll = async (i=intervals.length-1) => { await act(async()=>intervals[i]()) }
  const manual = async () => { await act(async()=>{void current.refetch()}) }
  const unmount = async () => { await act(async()=>root.unmount());mounted=false }
  const cleanup = async () => { if(mounted)await unmount();window.setInterval=originalSet;window.clearInterval=originalClear;host.remove() }
  return {render,state,settle,poll,manual,unmount,cleanup,requests,renders:()=>renders}
}
export async function run(selected?: string) {
  selectedScenario=selected
  results.length=0
  await test('01 B success then A success',async h=>{await h.render('A');await h.render('B');await h.settle(1,'B');await h.settle(0,'A');equal(h.state(),{data:'B',error:null,loading:false})})
  await test('02 A resolves while B pending',async h=>{await h.render('A');await h.render('B');await h.settle(0,'A');equal(h.state(),{error:null,loading:true});await h.settle(1,'B')})
  await test('03 A error after B success',async h=>{await h.render('A');await h.render('B');await h.settle(1,'B');await h.settle(0,'A error',true);equal(h.state(),{data:'B',error:null,loading:false})})
  await test('04 A success after B error',async h=>{await h.render('A');await h.render('B');await h.settle(1,'B error',true);await h.settle(0,'A');equal(h.state(),{error:'B error',loading:false})})
  await test('05 rapid A B C',async h=>{await h.render('A');await h.render('B');await h.render('C');await h.settle(2,'C');await h.settle(0,'A');await h.settle(1,'B');equal(h.state().data,'C')})
  await test('06 overlapping same-scope polls',async h=>{await h.render('A');await h.settle(0,'seed');await h.poll();await h.poll();await h.settle(2,'new');await h.settle(1,'old');equal(h.state(),{data:'new',error:null,loading:false})})
  await test('07a manual then interval',async h=>{await h.render('A');await h.manual();await h.poll();await h.settle(2,'poll');await h.settle(1,'manual');await h.settle(0,'initial');equal(h.state().data,'poll')})
  await test('07b interval then manual',async h=>{await h.render('A');await h.poll();await h.manual();await h.settle(2,'manual');await h.settle(1,'poll error',true);await h.settle(0,'initial');equal(h.state(),{data:'manual',error:null,loading:false})})
  await test('08 switch clears data and error',async h=>{await h.render('A');await h.settle(0,'A');await h.poll();await h.settle(1,'A error',true);await h.render('B');equal(h.state(),{error:null,loading:true})})
  await test('09 unmount pending',async h=>{await h.render('A');await h.unmount();const n=h.renders();await h.settle(0,'A');equal(h.renders(),n);await h.manual();equal(h.requests.length,1)})
  await test('10 stable scope SWR success error refetch',async h=>{await h.render('A');await h.settle(0,'seed');await h.render('A');equal(h.requests.length,1);await h.poll();equal(h.state(),{data:'seed',error:null,loading:false});await h.settle(1,'error',true);equal(h.state(),{data:'seed',error:'error',loading:false});await h.manual();await h.settle(2,'fresh');equal(h.state(),{data:'fresh',error:null,loading:false})})
  await test('11 A26 complete multi-page A after B',async h=>{
    const late=deferred<{data:{id:string}[];meta:{page:number;limit:number;total:number}}>();const pages:number[]=[]
    const a=()=>fetchAllPages(async(page,limit)=>{pages.push(page);return page===1?{data:Array.from({length:200},(_,i)=>({id:`A${i}`})),meta:{page,limit,total:201}}:late.promise})
    const b=()=>fetchAllPages(async(page,limit)=>({data:[{id:'B'}],meta:{page,limit,total:1}}))
    await h.render('A',a);equal(pages,[1,2]);await h.render('B',b);equal(h.state().data,[{id:'B'}]);await act(async()=>late.resolve({data:[{id:'A200'}],meta:{page:2,limit:200,total:201}}));equal(h.state(),{data:[{id:'B'}],error:null,loading:false})
  })
  await test('14 old interval after cleanup cannot start',async h=>{await h.render('A');await h.render('B');await h.poll(0);equal(h.requests.length,2);await h.settle(1,'B');await h.settle(0,'A');equal(h.state().data,'B')})
  await test('15 slow poll tries again sooner after a passing failure',async h=>{
    // Only the long waits are taken over: React and the page keep their own short timers.
    const waits:{fn:()=>void;ms:number;cleared:boolean}[]=[]
    const set=window.setTimeout,clear=window.clearTimeout
    window.setTimeout=((fn:()=>void,ms?:number,...rest:unknown[])=>(ms??0)<10_000?set(fn,ms,...rest):-waits.push({fn,ms:ms!,cleared:false})) as typeof window.setTimeout
    window.clearTimeout=((id?:number)=>{if(id!==undefined&&id<0)waits[-id-1].cleared=true;else clear(id)}) as typeof window.clearTimeout
    const open=()=>waits.filter(w=>!w.cleared)
    const fire=async()=>{const w=open()[0];w.cleared=true;await act(async()=>w.fn())}
    const busy=new ApiError(503,'layanan tidak tersedia')
    try{
      const slow={every:300_000,retryFast:true}
      await h.render('A',undefined,slow);await h.settle(0,busy,true);equal(open().map(w=>w.ms),[15_000])
      await fire();await h.settle(1,new ApiError(0,'x','network'),true);equal(open().map(w=>w.ms),[30_000])
      await fire();await h.settle(2,new ApiError(429,'x','http',undefined,100_000),true);equal(open().map(w=>w.ms),[100_000])
      // Coming back to the tab asks nothing before the server's pause is over, and asks once it is.
      const visible=async()=>{await act(async()=>{document.dispatchEvent(new Event('visibilitychange'))})}
      await visible();equal(h.requests.length,3)
      const now=Date.now;Date.now=()=>now()+100_000
      try{await visible();equal(h.requests.length,4)}finally{Date.now=now}
      await h.settle(3,'ok');equal(open().length,0);equal(h.state(),{data:'ok',error:null,loading:false})
      // A lasting refusal waits for the normal interval, and so does a wait that has grown up to it.
      await h.manual();await h.settle(4,new ApiError(403,'x'),true);equal(open().length,0)
      await h.manual();await h.settle(5,new ApiError(429,'x','http',undefined,300_000),true);equal(open().length,0)
      await h.manual();await h.settle(6,'ok');await h.manual();await h.settle(7,busy,true);equal(open().map(w=>w.ms),[15_000])
      // A hidden tab asks nothing; coming back asks at once.
      Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>'hidden'})
      try{await fire();equal(h.requests.length,8)}finally{delete (document as unknown as Record<string,unknown>).visibilityState}
      await act(async()=>{document.dispatchEvent(new Event('visibilitychange'))});equal(h.requests.length,9);equal(open().length,0)
      await h.settle(8,busy,true);await h.render('B',undefined,slow);equal(open().length,0)
      await h.settle(9,busy,true);await h.unmount();equal(open().length,0)
    }finally{window.setTimeout=set;window.clearTimeout=clear}
  })
  await test('16 without the option a failure waits for the interval',async h=>{
    const set=window.setTimeout;const long:number[]=[]
    window.setTimeout=((fn:()=>void,ms?:number,...rest:unknown[])=>{if((ms??0)>=10_000)long.push(ms!);return set(fn,ms,...rest)}) as typeof window.setTimeout
    try{await h.render('A',undefined,{every:300_000});await h.settle(0,new ApiError(503,'x'),true);await act(async()=>{document.dispatchEvent(new Event('visibilitychange'))});equal(long,[]);equal(h.requests.length,1)}
    finally{window.setTimeout=set}
  })
  return {environment:'real React 19 and Chromium DOM, controlled promises/interval callbacks',results,passed:results.filter(r=>r.passed).length,total:results.length}
}
Object.assign(window,{runPollingTests:run})
