import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

/**
 * Routes that authenticate themselves with bearer keys (CRON_SECRET /
 * WEALTH_OS_API_KEY). Schedulers have no session cookie, so the proxy must
 * pass these straight through — each handler fails closed on a bad token.
 */
const BEARER_AUTH_EXEMPT = ['/api/cron', '/api/internal', '/api/execute-copy-trades']

export function isBearerAuthRoute(pathname: string): boolean {
  return BEARER_AUTH_EXEMPT.some(p => pathname === p || pathname.startsWith(`${p}/`))
}

export async function updateSession(request: NextRequest) {
  const pathname = request.nextUrl.pathname

  // Bearer-auth routes do their own auth; never redirect or touch cookies.
  if (isBearerAuthRoute(pathname)) {
    return NextResponse.next({ request })
  }

  // API requests that carry a bearer token (the mobile app) authenticate at
  // the handler, which fails closed on a bad token. The proxy's job is only
  // to stop UNauthenticated cookie-session requests.
  if (pathname.startsWith('/api/') && request.headers.get('authorization')?.startsWith('Bearer ')) {
    return NextResponse.next({ request })
  }

  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          )
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  const {
    data: { user },
  } = await supabase.auth.getUser()

  // API callers can't follow a redirect to an HTML login page — answer 401.
  if (!user && pathname.startsWith('/api/')) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const isAuthPage = pathname.startsWith('/login') ||
    pathname.startsWith('/signup')

  if (!user && !isAuthPage && pathname !== '/') {
    const url = request.nextUrl.clone()
    url.pathname = '/login'
    return NextResponse.redirect(url)
  }

  if (user && process.env.WEALTH_PRIVATE_BETA === 'true') {
    const { data, error } = await supabase.from('wealth_beta').select('expires_at')
      .eq('user_id', user.id).is('revoked_at', null).gt('expires_at', new Date().toISOString()).maybeSingle()
    if (error || !data) return new NextResponse('Private beta access required. Contact the operator to review your invitation.', {
      status: error ? 503 : 403, headers: {'Cache-Control':'no-store','Content-Type':'text/plain'}
    })
  }

  if (user && isAuthPage) {
    const url = request.nextUrl.clone()
    url.pathname = '/dashboard'
    return NextResponse.redirect(url)
  }

  return supabaseResponse
}
