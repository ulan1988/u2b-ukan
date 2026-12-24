import { getSession } from '@/lib/auth'
import RaskroyCabinet from '@/components/portals/RaskroyCabinet'
import CabinetLogin from '@/components/portals/CabinetLogin'

export const dynamic = 'force-dynamic'

// Кабинет «Приёмка / Раскрой» со своим входом (как кабинет листов): залогинен → калькулятор
// раскроя, иначе → форма входа. Пока без связи с заявками — её владелец назовёт отдельно.
export default async function RaskroyPage() {
  const session = await getSession()
  if (!session) return <CabinetLogin title="Приёмка · Раскрой" icon="📐" />
  return <RaskroyCabinet userName={session.name} />
}
