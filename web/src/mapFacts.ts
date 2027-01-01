import type { Dict } from './api'

type Translate = (key: string, values?: Record<string, string | number>) => string
export type LinkKind = 'Local proposal' | 'Winning bid' | 'Local match' | 'Cross-platform match'
export type ParcelFact = { text: string; courier?: string; link?: LinkKind; important?: boolean }

export function parcelCourier(frame: Dict, stage: number, id: string): string | undefined {
  return (stage === 4 ? frame.after : frame.before).parcels[id]?.vehicle_id ?? undefined
}

function clock(seconds: number) {
  return [seconds / 3600, (seconds / 60) % 60, seconds % 60]
    .map((n) => String(Math.floor(n)).padStart(2, '0'))
    .join(':')
}

// The auction names a platform. Only a recorded draw or a single candidate identifies its courier.
function winnerCourier(detail: Dict, winner: string) {
  const drawn = detail.evidence?.find((e: Dict) => e.kind === 'candidate_draw' && e.platform_id === winner)
  const candidates = detail.intent_candidates?.find((e: Dict) => e.platform === winner)?.vehicle_ids
  return drawn?.vehicle_id ?? (candidates?.length === 1 ? candidates[0] : undefined)
}

export function parcelFact(
  frame: Dict,
  stage: number,
  id: string,
  parcel: Dict,
  t: Translate,
  assignment?: Dict,
): ParcelFact {
  const detail = frame.details[id] ?? {}
  const state = (stage === 4 ? frame.after : frame.before).parcels[id]
  const courier = parcelCourier(frame, stage, id)
  const text = t(state?.status?.replaceAll('_', ' ') ?? '')
  if (stage === 0) return { text, courier }
  if (stage === 1) {
    const info = [
      parcel.fare != null && t('Fare') + ' ' + parcel.fare.toFixed(2),
      parcel.capacity_units != null && t('{{n}} units', { n: parcel.capacity_units }),
      parcel.deadline_s != null && clock(parcel.deadline_s),
    ]
    return { text: info.filter(Boolean).join(' · ') || text, courier }
  }
  if (stage === 4) {
    const receipt = detail.origin_receipt ?? detail.serving_receipt
    const original = receipt?.assignment_frame
    if (receipt && original != null && original < frame.batch)
      return {
        text: t('Pickup · B{{batch}} sale · ΔOP 0', { batch: original }),
        courier: courier ?? detail.serving_receipt?.vehicle_id,
        important: true,
      }
    const fresh = !!assignment || (courier && !frame.before.parcels[id]?.vehicle_id)
    if (fresh) {
      const serving = assignment?.serving_platform_id ?? state?.serving_platform
      const credits = [
        detail.item_utility != null && parcel.origin + ' ' + detail.item_utility.toFixed(4),
        assignment?.cross_serving_utility_amount != null &&
          serving + ' ' + assignment.cross_serving_utility_amount.toFixed(4),
      ].filter(Boolean)
      return {
        text: [t(receipt ? 'Assigned and picked up' : 'Assigned'), credits.length && 'OP ' + credits.join(' / ')]
          .filter(Boolean)
          .join(' · '),
        courier: assignment?.vehicle_id ?? courier,
        link: serving ? (serving === parcel.origin ? 'Local match' : 'Cross-platform match') : undefined,
        important: true,
      }
    }
    const released = frame.decisions[id] === 'RELEASE' && state?.status === 'cross_pool'
    return { text: receipt ? t('Pickup receipt') : released ? t('RELEASE') : text, courier, important: !!receipt || released }
  }

  const action = frame.decisions[id]
  if (stage === 3) {
    const award = detail.awards?.[0]
    if (award)
      return {
        text: t('Winner') + ' ' + award.winner + (award.winner_bid == null ? '' : ' · ' + award.winner_bid.toFixed(4)),
        courier: winnerCourier(detail, award.winner),
        link: 'Winning bid',
        important: true,
      }
    if (detail.auction_attempts?.length || detail.valid_bids?.length) {
      const quotes = detail.valid_bids?.map((b: Dict) => b.platform + ' ' + b.amount.toFixed(4)) ?? []
      return { text: [t('No award'), ...quotes].join(' · '), important: true }
    }
  }
  const proposal = detail.local_matches?.[0]
  if (proposal) {
    const rejected = detail.evidence?.some(
      (e: Dict) => e.kind === 'local_validation' && e.vehicle_id === proposal.vehicle_id && e.rejected,
    )
    if (rejected) return { text: t('Proposal rejected'), important: true }
    return {
      text: t('Local proposal'),
      courier: proposal.vehicle_id,
      link: 'Local proposal',
      important: true,
    }
  }
  if (action) {
    const options = detail.local_options?.length
    return {
      text: t(action) + (options ? ' · ' + t('{{n}} candidates', { n: options }) : ''),
      important: true,
    }
  }
  return { text, courier }
}
