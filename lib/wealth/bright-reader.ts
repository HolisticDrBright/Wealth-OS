import 'server-only'
import {readFile,stat} from 'node:fs/promises'
import {isAbsolute,join} from 'node:path'
import {brightMonth,monthOk} from './books'

// Read only from the operator's local export directory. No credentials or network requests.
export async function readBright(owner:string,month:string){
  const dir=process.env.WEALTH_BRIGHT_EXPORT_DIR
  if(!dir||!owner||owner!==process.env.WEALTH_BRIGHT_OWNER_ID||!monthOk(month)||!isAbsolute(dir))return null
  try{
    const file=join(dir,month+'.json')
    const info=await stat(file)
    if(!info.isFile()||info.size>500000)return null
    const data=brightMonth(await readFile(file,'utf8'),month)
    return data&&{...data,modified:info.mtime.toISOString()}
  }catch{return null}
}