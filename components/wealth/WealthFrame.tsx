'use client'
import {useEffect,useState,type ReactNode} from 'react'
import {usePathname} from 'next/navigation'
import Link from 'next/link'
import {House,ChartSpline,Wallet,ReceiptText,Brain,Sun,Moon,SlidersHorizontal,Eye,EyeOff} from 'lucide-react'

const dock=[['/dashboard','Home',House],['/portfolio','Invest',ChartSpline],['/plan','Plan',Wallet],['/tax','Taxes',ReceiptText],['/advisor','Advisor',Brain]] as const
const widgets={history:'Balance history',health:'Financial checkup',weekly:'Weekly activity',research:'Research and trade log'}
export function WealthFrame({children}:{children:ReactNode}){
 const path=usePathname()
 const [light,theme]=useState(false)
 const [off,hide]=useState<string[]>([])
 const [editing,edit]=useState(false)
 const [privateMode,mask]=useState(false)
 useEffect(()=>{try{
  theme(localStorage.getItem('wo.theme')==='light')
  const saved=localStorage.getItem('wo.widgets')?.split(',')??[]
  hide(Object.keys(widgets).filter(k=>saved.includes(k)))
 }catch{}},[])
 function save(key:string,value:string){try{localStorage.setItem('wo.'+key,value)}catch{}}
 const dashboard=path==='/dashboard'
 const enabled=dashboard||path==='/plan'
 return <>
 <div className={'wealth-frame flex-1 overflow-y-auto '+(enabled&&light?'daylight':'')} data-hidden={off.join(' ')}>
 {enabled&&<div className="wo-tools print:hidden">
 <span>{dashboard?'Wealth overview':'Financial planning'}</span>
 {dashboard&&<button aria-label="Customize dashboard" aria-expanded={editing} onClick={()=>edit(!editing)}><SlidersHorizontal size={17}/></button>}
 <button aria-label={privateMode?'Reveal page':'Conceal page'} onClick={()=>mask(!privateMode)}>{privateMode?<EyeOff size={17}/>:<Eye size={17}/>}</button>
 <button aria-label={light?'Dark theme':'Light theme'} onClick={()=>{theme(!light);save('theme',light?'dark':'light')}}>{light?<Moon size={17}/>:<Sun size={17}/>}</button>
 </div>}
 {dashboard&&editing&&<fieldset className="wo-options print:hidden"><legend>Dashboard sections on this device</legend>{Object.entries(widgets).map(([key,label])=><label key={key}><input type="checkbox" checked={!off.includes(key)} onChange={()=>{const next=off.includes(key)?off.filter(x=>x!==key):[...off,key];hide(next);save('widgets',next.join(','))}}/> {label}</label>)}</fieldset>}
 {enabled&&privateMode&&<p className="p-10 text-center">Page concealed. Select the eye to reveal it.</p>}
 <div hidden={enabled&&privateMode}>{children}</div>
 </div>
 <nav aria-label="Quick navigation" className="flex shrink-0 justify-around border-t border-line-strong bg-bg-0 pb-[env(safe-area-inset-bottom)] md:hidden print:hidden">
 {dock.map(([url,label,Icon])=><Link key={url} href={url} aria-current={path===url?'page':undefined} className={'flex flex-1 flex-col items-center gap-1 py-2 text-[11px] '+(path===url?'text-teal-200':'text-slate-400')}><Icon size={19}/>{label}</Link>)}
 </nav>
 </>
}