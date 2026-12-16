'use server'
import {createClient} from '@/lib/supabase/server'
import {parseBook} from '@/lib/wealth/books'
import {revalidatePath} from 'next/cache'

export async function saveBook(data:FormData){
  const book=parseBook(Object.fromEntries(data))
  if(!book)return 'Check the month and all five amounts. Enter zero if applicable.'
  const db=await createClient()
  const {data:{user}}=await db.auth.getUser()
  if(!user)return 'Sign in again.'
  const previous=data.get('version')
  const values={...book,user_id:user.id,updated_at:new Date().toISOString()}
  const query=previous?db.from('wealth_books').update(values).eq('user_id',user.id).eq('entity',book.entity).eq('period',book.period).eq('updated_at',String(previous)):db.from('wealth_books').insert(values)
  const {error}=await query.select('period').single()
  if(error)return 'Save failed. Refresh to check for another edit or an unavailable database.'
  revalidatePath('/plan')
  return 'Saved.'
}
