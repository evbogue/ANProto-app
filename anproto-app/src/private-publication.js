import { privateDocument, privateWriters } from './private-events.js'

const newestFirst = (a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
const equalWriters = (a, b) => a.length === b.length && a.every(writer => b.includes(writer))

export function publicationReview(thread, message, document = privateDocument(thread, message), proposalId) {
  const events = thread.publications?.[message.id] || []
  const versions = new Map(document.versions.map(row => [row.id, row.parsed.body]))
  versions.set(message.id, message.text)
  const available = new Set(privateWriters(thread, message))
  const writers = (document.policy?.parsed.writers || []).filter(key => available.has(key))
  const proposals = events.filter(row => row.type === 'publication-proposal' && row.author === message.author &&
    versions.has(row.version) && versions.has(row.head)).sort(newestFirst)
  const byId = new Map(proposals.map(row => [row.id, row]))
  const published = events.filter(row => row.type === 'publication-complete' && row.author === message.author &&
    byId.get(row.proposal)?.key === row.key).sort(newestFirst).at(-1)
  const proposal = proposalId === undefined ? proposals[0] : byId.get(proposalId)
  const creditable = version => {
    const contributors = new Set(document.contributorsFor(version))
    return writers.filter(key => contributors.has(key))
  }
  const validCredits = row => Array.isArray(row.credits) && row.credits.every(credit => creditable(row.version).includes(credit.author))
  const current = Boolean(proposal && validCredits(proposal) && proposal.head === (document.current?.id || message.id) &&
    proposal.grant === document.policy?.id && equalWriters(proposal.writers, writers))
  const decisions = new Map()
  if (proposal) {
    for (const row of events) {
      if (row.type !== 'publication-signoff' || row.proposal !== proposal.id || !proposal.writers.includes(row.author)) continue
      const before = decisions.get(row.author)
      if (!before || newestFirst(row, before) < 0) decisions.set(row.author, row)
    }
  }
  const approved = new Set([...decisions].filter(([, row]) => row.approved).map(([author]) => author))
  return {
    proposal, published, current, writers, creditable, approved, text: versions.get(proposal?.version),
    ready: current && proposal.writers.every(writer => approved.has(writer)),
  }
}

export function canSendPrivatePublication(thread, { author, key }, event) {
  const message = thread.messages.find(row => row.id === event.target)
  if (!message) return false
  const document = privateDocument(thread, message)
  const review = publicationReview(thread, message, document)
  if (event.type === 'publication-proposal') {
    return author === message.author && !review.published && Array.isArray(event.writers) &&
      equalWriters(event.writers, review.writers) && Array.isArray(event.credits) &&
      event.credits.every(credit => review.creditable(event.version).includes(credit?.author)) &&
      event.grant === document.policy?.id && event.head === (document.current?.id || message.id) &&
      (thread.draftBaselineAt
        ? event.version === (document.current?.id || message.id)
        : event.version === message.id || document.versions.some(row => row.id === event.version))
  }
  if (event.type === 'publication-signoff') {
    return !review.published && review.current && event.proposal === review.proposal.id &&
      review.writers.includes(author)
  }
  if (!review.published && author === message.author) {
    const previous = publicationReview(thread, message, document, event.proposal)
    return previous.proposal?.key === key
  }
  return false
}
