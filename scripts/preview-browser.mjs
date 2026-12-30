import {preview} from 'vite'
import {createReadStream,createWriteStream,existsSync,readdirSync,readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {createBrotliDecompress} from 'node:zlib'
import {pipeline} from 'node:stream/promises'
import {createRequire} from 'node:module'

// Use the workspace browser cache without adding browser automation to the app.
const puppeteer=createRequire(new URL('../.local/browser/package.json',import.meta.url))('puppeteer-core')

export async function checkPreview(run) {
  const server=await preview({preview:{host:'127.0.0.1',port:0,strictPort:true,open:false}})
  const url='http://127.0.0.1:'+server.httpServer.address().port
  let browser
  try {
    const files=['index.html',...readdirSync('dist/assets').map(a=>'assets/'+a)]
    const content=files.filter(p=>!p.endsWith('.png')).map(p=>readFileSync('dist/'+p,'utf8')).join(' ')
    for (const file of files) {
      const res=await fetch(url+'/'+file)
      assert.equal(res.status,200)
      assert.deepEqual(Buffer.from(await res.arrayBuffer()),readFileSync('dist/'+file))
      if(file!=='index.html')assert.ok(content.includes(file.split('/')[1]))
    }
    console.log('verified',url,files)
    const executablePath=process.env.TMPDIR+'/chrome-headless'
    if (!existsSync(executablePath)) {
      await pipeline(createReadStream('.local/browser/node_modules/@sparticuz/chromium/bin/chromium.br'),
        createBrotliDecompress(),createWriteStream(executablePath,{mode:0o755}))
    }
    browser=await puppeteer.launch({
      executablePath,args:['--no-sandbox','--no-zygote','--disable-gpu','--disable-dev-shm-usage'],
      headless:'shell',pipe:false,dumpio:false,timeout:15000,
    })
    console.log(await browser.version())
    const page=await browser.newPage()
    const errors=[]
    page.on('pageerror',e=>errors.push(e.message))
    page.on('console',msg=>{if(msg.type()==='error')errors.push(msg.text())})
    page.on('response',r=>{if(r.status()>=400)errors.push(String(r.status())+r.url())})
    page.on('requestfailed',r=>errors.push(r.url()))
    page.setDefaultTimeout(12000)
    await page.setRequestInterception(true)
    page.on('request',req=>req.url().startsWith(url+'/') ? req.continue() : req.abort())
    await run(page,url)
    assert.deepEqual(errors,[])
  } finally {
    try { await browser?.close() }
    finally {
      server.httpServer.closeAllConnections()
      await server.close()
      console.log('closed',url)
    }
  }
}
