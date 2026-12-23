import { chromium } from '../../shared/node_modules/playwright/index.mjs'
import { createServer } from 'vite'
import assert from 'node:assert/strict'

const fixture = `
import {createRoot} from 'react-dom/client'
import {PostCard} from '/src/PostCard.jsx'
import '/src/index.css'
const id = 'A'.repeat(43)+'='
const actor = i => ({ id: String(i), author: String(i).repeat(43)+'=', parsed:{name:'Reader '+i} })
const activity = { reactions:[['👍',[1,2,3,4].map(actor)],['❤️',[4,5].map(actor)]], reposts:[], quotes:[] }
const post = { id, author:id, timestamp:Date.now()-120000, parsed:{name:'dot',body:'A shared sync path for images, posts and Git updates. One less thing to maintain.'} }
const root = createRoot(document.getElementById('root'))
window.draw = activity => root.render(<PostCard post={post} identity={actor(1).author} versions={[]} replyCount={2} activity={activity}
  onInteract={(_,operation)=>window.action=operation} onCompose={kind=>window.composed=kind}/>)
window.draw(activity)
`
const server = await createServer({ server:{ host:'127.0.0.1',port:0 }, plugins:[{
  name:'fixture', resolveId(id){ if(id==='/fixture.jsx') return id },
  load(id){ if(id==='/fixture.jsx') return fixture },
  transformIndexHtml:{ order:'pre', handler:()=>'<html class="dark"><head></head><body style="padding:16px"><div id="root"></div><script type="module" src="/fixture.jsx"></script></body></html>' }
}] })
await server.listen()
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ colorScheme:'dark', deviceScaleFactor:2 })
  page.setDefaultTimeout(5000)
  const chips = page.locator('.reaction-toggle')
  page.on('pageerror', e=>console.error(e.message))
  page.on('console', m=>{ if(m.type()==='error') console.error(m.text().slice(0,300)) })
  await page.goto(server.resolvedUrls.local[0])
  const footer = page.locator('.social-actions')
  await footer.waitFor({ timeout:8000 })
  await page.evaluate(()=>document.fonts.ready)
  for (const width of [680,320,390]) {
    await page.setViewportSize({ width,height:600 })
    assert.deepEqual(await chips.allTextContents(), ['👍','❤️'])
    assert.equal(await footer.getByLabel('React',{exact:true}).innerText(),'')
    assert.equal(await footer.getByRole('button',{name:'Quote',exact:true}).count(),0)
    await footer.getByLabel('Repost or quote').click()
    await page.getByRole('menuitem',{name:'Repost',exact:true}).waitFor()
    await page.getByRole('menuitem',{name:'Quote',exact:true}).waitFor()
    const heights = await page.getByRole('menuitem').evaluateAll(items => items.map(item => item.offsetHeight))
    assert(heights.every(height => height >= 44))
    await page.keyboard.press('Escape')
    await page.getByRole('menu').waitFor({state:'hidden'})
    await page.mouse.move(0,0)
    const height = await page.locator('#root').evaluate(el=>Math.ceil(el.getBoundingClientRect().bottom)+16)
    if(process.env.PREVIEW) await page.screenshot({path:process.env.PREVIEW+'/'+width+'.png',clip:{ x:0,y:0,width,height }})
    assert(await footer.evaluate(el=>el.scrollWidth<=el.clientWidth), 'overflow at '+width)
  }
  await page.getByLabel('Repost or quote').click()
  await page.getByRole('menuitem',{name:'Quote'}).click()
  assert.equal(await page.evaluate(()=>window.composed),'quote')
  const count = page.locator('.reaction-count').first()
  assert.equal(await count.locator('.reaction-face').count(), 3)
  assert.deepEqual(await page.locator('.reaction-total').allTextContents(), ['4','2'])
  await count.hover()
  const preview = page.locator('.reaction-preview').first()
  await preview.waitFor()
  assert.equal(await preview.textContent(), '👍 You, Reader 2, Reader 3 and 1 more')
  await page.mouse.move(0,0)
  await chips.first().focus()
  await page.keyboard.press('Tab')
  await preview.waitFor()
  assert(await count.evaluate(el => el === document.activeElement))
  await count.click()
  await page.getByRole('dialog').getByRole('link',{name:'Reader 4'}).waitFor()
  assert.equal(await page.evaluate(()=>window.action), undefined)
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({state:'detached'})
  await chips.first().click()
  assert.deepEqual(await page.evaluate(()=>window.action),{type:'reaction',emoji:'👍',active:false})
  await page.getByRole('button',{name:'React',exact:true}).click()
  const search = page.getByRole('searchbox')
  await search.fill('rocket')
  await page.getByTitle('rocket',{exact:true}).click()
  assert.deepEqual(await page.evaluate(()=>window.action),{type:'reaction',emoji:'🚀',active:true})
  await search.waitFor({ state:'detached' })
  await page.getByRole('button',{name:'React',exact:true}).click()
  const firstResult = page.getByRole('group',{name:'Emoji results'}).getByRole('button').first()
  for (const [query, expected] of [['heart','❤️'],['LOVE','❤️'],['heart on fire','❤️‍🔥'],['like','👍'],['thumbs up','👍']]) {
    await search.fill(query)
    assert.equal(await firstResult.innerText(), expected)
    assert.equal(await page.locator('summary').count(), 0)
  }
  await search.fill('zzzznothing')
  await page.getByText('No emoji found.',{exact:false}).waitFor()
  await search.fill('👍')
  await page.getByRole('button',{name:'👍',exact:true}).click()
  assert.deepEqual(await page.evaluate(()=>window.action),{type:'reaction',emoji:'👍',active:false})
  await search.waitFor({ state:'detached' })
  await page.evaluate(() => window.action = null)
  await chips.first().hover()
  await page.mouse.down()
  await page.getByText('Reader 1').waitFor()
  await page.mouse.up()
  assert.equal(await page.evaluate(() => window.action), null)
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({state:'detached'})
  await page.getByLabel('More message actions').click()
  await page.getByRole('menuitem',{name:'Post activity'}).click()
  await page.getByRole('dialog',{name:'Post activity'}).waitFor()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({state:'detached'})
  const favorites = await page.evaluate(async () => {
    const {recordEmoji, frequentEmoji} = await import('/src/emoji-history.js')
    const viewer = '1'.repeat(43) + '='
    for (const emoji of ['🌱','💯','😂','🎉','🔥','🚀','🍕','🚀']) recordEmoji(viewer, emoji)
    return [frequentEmoji(viewer), frequentEmoji('someone else')]
  })
  assert.deepEqual(favorites, [['🚀','🍕','🔥','🎉','😂','💯'], []])
  await page.reload()
  await page.getByRole('button',{name:'React',exact:true}).click()
  await firstResult.waitFor()
  assert.deepEqual((await page.getByRole('group',{name:'Emoji results'}).getByRole('button').allTextContents()).slice(0,6),favorites[0])
  await page.keyboard.press('Escape')
  const positions = () => footer.locator('button:visible').evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().x))
  const before = await positions()
  await page.evaluate(()=>window.draw({reactions:['👍','❤️','🎉','🔥'].map(key=>[key,[{id:key,author:'test',parsed:{}}]])}))
  await page.getByLabel('Show all reactions').click()
  assert.deepEqual(await chips.allTextContents(), ['👍','❤️','🎉','🔥'])
  assert.deepEqual(await positions(),before)
  await page.getByLabel('Show fewer reactions').click()
  await page.evaluate(()=>window.draw({reactions:['👍','❤️','🎉','🔥'].map(key=>[key,[{id:key,author:key==='🔥'?'1'.repeat(43)+'=':'test',parsed:{}}]])}))
  await page.locator('.reaction-toggle[aria-pressed=true]').filter({hasText:'🔥'}).waitFor()
  assert.equal(await page.getByLabel('Show all reactions').count(),0)
  for (const n of [0,1,1000]) {
    await page.evaluate(n=>window.draw({ reactions:n ? [['👍',Array.from({length:n},(_,i)=>({author:String(i),id:String(i),parsed:{}}))]] : [] }),n)
    if (n) await page.locator('.reaction-total').filter({hasText:String(n)}).waitFor()
    else await chips.first().waitFor({state:'detached'})
    assert.deepEqual(await positions(),before)
  }
} finally {
  await browser.close()
  await server.close()
}
