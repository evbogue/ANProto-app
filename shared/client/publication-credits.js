import { validWriters } from './document-revisions.js'

export function validPublicationCredits(credits, author) {
  return Array.isArray(credits) && validWriters(credits.map(credit => credit?.author), author) &&
    credits.every(credit => typeof credit.name === 'string' && credit.name === credit.name.trim() &&
      credit.name.length > 0 && credit.name.length <= 80 && !/[\p{Cc}\p{Cf}]/u.test(credit.name))
}

export function publicationCredits(post) {
  return validPublicationCredits(post.parsed.credits, post.author) ? post.parsed.credits : []
}
