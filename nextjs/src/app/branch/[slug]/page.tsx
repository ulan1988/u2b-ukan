import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { getSession } from '@/lib/auth'
import { userBySlug } from '@/services/auth.service'
import { orgById } from '@/repositories/refs.repo'
import BranchPortal from '@/components/portals/BranchPortal'
import SellerPortal from '@/components/portals/SellerPortal'

export const dynamic = 'force-dynamic'

// Свой манифест кабинета → отдельный устанавливаемый PWA (Касса магазина / Кабинет мастера).
export async function generateMetadata({ params }: { params: { slug: string } }): Promise<Metadata> {
  return { title: 'U2B — кабинет', manifest: `/branch/${params.slug}/manifest`, appleWebApp: { capable: true, statusBarStyle: 'black-translucent', title: 'Касса' } }
}

// Кабинет филиала. Вид зависит от организации: производитель (`producer_seller`) получает стол
// мастера (заказы/производство/листы), магазин-продавец (`seller`) — кассу продавца.
async function portalFor(user: { id: string; name: string; orgId: string; slug?: string | null }, viewAs = false) {
  const org = await orgById(user.orgId)
  const u = { id: user.id, name: user.name, orgId: user.orgId, slug: user.slug ?? undefined }
  if (org?.kind === 'seller') return <SellerPortal user={u} orgName={org.name} />
  return <BranchPortal user={u} viewAs={viewAs} />
}

export default async function BranchPage({ params }: { params: { slug: string } }) {
  const session = await getSession()
  // Не авторизован → отдельный вход магазина/филиала: слаг долетает до логина,
  // чтобы показать ТОЛЬКО кабинет этого филиала (продавец не видит админский) и вернуть в кассу.
  if (!session) redirect(`/login?from=/branch/${params.slug}`)
  const isAdmin = ['admin', 'super_admin', 'bookkeeper'].includes(session.role)
  if (session.role === 'branch') return await portalFor(session as any)
  if (isAdmin) {
    const target = await userBySlug(params.slug)
    // Свой кабинет (у Нипы вход под ролью admin) — звонок есть; чужой, открытый админом «от имени», — без звонка.
    if (target) return await portalFor(target, (target as any).id !== (session as any).id)
  }
  redirect('/admin')
}
