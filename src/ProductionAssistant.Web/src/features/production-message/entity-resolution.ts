import type { ProductionMessageLexicon } from './lexicon-types'
import { normalizeAliasKey } from './normalization'
import type { FieldMatchSource, ProjectOption } from './types'

export type EntityResolutionStatus = 'auto' | 'ambiguous' | 'unmatched'

export interface EntityResolutionResult {
  status: EntityResolutionStatus
  matched?: ProjectOption
  candidates: ProjectOption[]
  matchedBy?: FieldMatchSource
  matchedAliasId?: string
}

const NOISE_SUFFIX_RE = /(?:项目部|项目|工程)$/

function normalizeQuery(raw: string): string {
  const collapsed = raw.trim().replace(/\s+/g, '')
  const stripped = collapsed.replace(NOISE_SUFFIX_RE, '')
  return stripped.length >= 2 ? stripped : collapsed
}

function normalizeText(value: string | undefined): string {
  return (value ?? '').normalize('NFKC').trim().replace(/\s+/g, '').toLowerCase()
}

function isOrderedSubsequence(needle: string, haystack: string): boolean {
  if (!needle || !haystack || needle.length > haystack.length) return false
  let i = 0
  for (let j = 0; j < haystack.length && i < needle.length; j += 1) {
    if (needle[i] === haystack[j]) {
      i += 1
    }
  }
  return i === needle.length
}

function scoreFieldMatch(needle: string, haystack: string): number {
  if (!needle || !haystack) return 0
  if (haystack === needle) return 48
  if (haystack.includes(needle)) {
    const coverage = needle.length / haystack.length
    const prefixBonus = haystack.startsWith(needle) ? 8 : 0
    return 24 + Math.round(coverage * 18) + prefixBonus
  }
  if (needle.length >= 2 && isOrderedSubsequence(needle, haystack)) {
    const coverage = needle.length / haystack.length
    return 10 + Math.round(coverage * 10)
  }
  return 0
}

function getStatusWeight(status: string | undefined): number {
  const normalized = (status ?? '').trim()
  if (!normalized) return 4
  if (normalized.includes('生产')) return 30
  if (normalized.includes('预投')) return 24
  if (normalized.includes('安调')) return 12
  if (normalized.includes('验收')) return 6
  if (normalized.includes('完成') || normalized.includes('暂停')) return 0
  return 4
}

function scoreDualAtomicFields(query: string, customer: string, product: string): number {
  if (query.length < 2 || !customer || !product) return 0
  let best = 0
  for (let splitIdx = 1; splitIdx < query.length; splitIdx += 1) {
    const left = query.slice(0, splitIdx)
    const right = query.slice(splitIdx)

    const forwardLeft = scoreFieldMatch(left, customer)
    const forwardRight = scoreFieldMatch(right, product)
    if (forwardLeft > 0 && forwardRight > 0) {
      const score = 100 + forwardLeft + forwardRight
      if (score > best) best = score
    }

    const reverseLeft = scoreFieldMatch(left, product)
    const reverseRight = scoreFieldMatch(right, customer)
    if (reverseLeft > 0 && reverseRight > 0) {
      const score = 96 + reverseLeft + reverseRight
      if (score > best) best = score
    }
  }
  return best
}

function scoreProject(query: string, project: ProjectOption): number {
  const name = normalizeText(project.name)
  const workOrder = normalizeText(project.workOrder)
  const customer = normalizeText(project.customer)
  const product = normalizeText(project.product)

  const dualScore = scoreDualAtomicFields(query, customer, product)
  const nameScore = scoreFieldMatch(query, name)
  const customerScore = scoreFieldMatch(query, customer)
  const productScore = scoreFieldMatch(query, product)
  const workOrderScore = workOrder && workOrder.includes(query) ? 36 : 0

  const baseScore = Math.max(
    dualScore,
    nameScore > 0 ? nameScore + Math.min(customerScore, 16) + Math.min(productScore, 16) : 0,
    customerScore > 0 ? customerScore + 12 : 0,
    productScore > 0 ? productScore + 10 : 0,
    workOrderScore,
  )

  if (baseScore <= 0) return 0
  return baseScore + getStatusWeight(project.status)
}

const AUTO_CONFIDENCE_MARGIN = 20

export function resolveProjectCandidates(
  rawQuery: string,
  projects: ProjectOption[],
  lexicon?: ProductionMessageLexicon,
): EntityResolutionResult {
  const trimmed = rawQuery.trim()
  if (!trimmed || projects.length === 0) {
    return { status: 'unmatched', candidates: [] }
  }

  // Step 1: Exact standard master match (NFKC + trim + lowercase)
  const exactKey = trimmed.normalize('NFKC').trim().toLowerCase()
  const exact = projects.find(
    (p) =>
      p.name.normalize('NFKC').trim().toLowerCase() === exactKey ||
      (Boolean(p.workOrder) && p.workOrder!.normalize('NFKC').trim().toLowerCase() === exactKey),
  )
  if (exact) {
    return { status: 'auto', matched: exact, candidates: [exact], matchedBy: 'exact' }
  }

  // Step 2: Alias crosswalk lookup (validate targetId still exists in current projects)
  if (lexicon?.aliases && lexicon.aliases.length > 0) {
    const keyStripped = normalizeAliasKey(trimmed, { stripProjectSuffix: true })
    const keyRaw = normalizeAliasKey(trimmed, { stripProjectSuffix: false })
    const projectById = new Map(projects.map((p) => [p.id, p]))

    const matchedAlias = lexicon.aliases.find(
      (alias) =>
        alias.scope === 'project' &&
        (alias.normalizedKey === keyStripped || alias.normalizedKey === keyRaw) &&
        projectById.has(alias.targetId),
    )
    if (matchedAlias) {
      const target = projectById.get(matchedAlias.targetId)!
      return {
        status: 'auto',
        matched: target,
        candidates: [target],
        matchedBy: 'alias',
        matchedAliasId: matchedAlias.id,
      }
    }
  }

  // Step 3: Fuzzy scoring fallback
  const query = normalizeText(normalizeQuery(trimmed))
  if (!query) {
    return { status: 'unmatched', candidates: [] }
  }

  const scored: Array<{ project: ProjectOption; score: number; statusWeight: number }> = []
  for (const project of projects) {
    const score = scoreProject(query, project)
    if (score > 0) {
      scored.push({
        project,
        score,
        statusWeight: getStatusWeight(project.status),
      })
    }
  }

  if (scored.length === 0) {
    return { status: 'unmatched', candidates: [] }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    if (b.statusWeight !== a.statusWeight) return b.statusWeight - a.statusWeight
    return a.project.name.localeCompare(b.project.name, 'zh-CN')
  })

  const candidates = scored.map((item) => item.project)
  if (scored.length === 1) {
    return { status: 'auto', matched: candidates[0], candidates, matchedBy: 'fuzzy_auto' }
  }

  const margin = scored[0].score - scored[1].score
  if (margin >= AUTO_CONFIDENCE_MARGIN) {
    return { status: 'auto', matched: candidates[0], candidates, matchedBy: 'fuzzy_auto' }
  }

  return { status: 'ambiguous', candidates }
}
