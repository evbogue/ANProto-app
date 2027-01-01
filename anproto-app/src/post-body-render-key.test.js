import assert from 'node:assert/strict'
import test from 'node:test'
import { revisionMedia } from '../../shared/client/andfs.js'
import { postBodyAttachmentKey } from './post-body-render-key.js'

test('reindexed edited video metadata does not change the renderer lifetime', () => {
  const original = { parsed: { name: 'Author', body: 'Original', media_source: 'https://old.test' } }
  const edit = { id: 'edit', parsed: { type: 'video', mime: 'video/mp4', andfs: 'A'.repeat(43),
    media_inline: 'playable', media_url: '/#' + 'A'.repeat(43), media_size: 100, poster: '/#' + 'P'.repeat(43) } }
  const next = { id: 'text', parsed: { editBase: edit.id, body: 'Changed text' } }
  const key = postBodyAttachmentKey(revisionMedia(original,[edit]))
  assert.equal(key, postBodyAttachmentKey(revisionMedia(structuredClone(original), structuredClone([next,edit]))))
  assert.equal(key, postBodyAttachmentKey(revisionMedia({parsed:{...original.parsed,name:'New profile'}},[edit])))
  assert.equal(JSON.parse(key).media_source, undefined, 'portable edit must not use the old attachment source')
  for (const [field, value] of Object.entries({ andfs:'B'.repeat(43), poster:'/#'+'Q'.repeat(43), media_size:101,
    media_source:'https://new.test', media_inline:'other', media_name:'New name', mime:'video/webm' })) {
    assert.notEqual(key, postBodyAttachmentKey(revisionMedia(original,[{...edit, parsed:{...edit.parsed,[field]:value}}])), field)
  }
  assert.notEqual(postBodyAttachmentKey({ type:'video',blob:'old' }),postBodyAttachmentKey({type:'video',blob:'new'}))
})
