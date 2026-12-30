import assert from 'node:assert/strict'

// Card lists share the right column, count controls and breakpoint.
export function snapshotLayout(page,kind) {
  const prefix='.'+kind, panel=prefix+'s', row=prefix+'-row'
  async function fits() {
    const overflow=await page.$$eval([
      '.app','.metrics','.status-tabs','.status-tabs button',panel,panel+' .metric-heading',
      prefix+'-counts',prefix+'-counts button',prefix+'-summary',prefix+'-list',
      panel+' .search',row,row+' dd',row+' .endpoint',row+' .port-owner',row+' .disk-mount','.snapshot-time',
    ].join(','),(nodes,panel)=>nodes.filter(e=>e.scrollWidth>e.clientWidth+1 || e.getBoundingClientRect().right>innerWidth+1 ||
      (e.matches('.metrics,'+panel) && e.scrollHeight>e.clientHeight+1)).map(e=>[e.className,e.clientWidth,e.scrollWidth,e.clientHeight,e.scrollHeight]),panel)
    assert.deepEqual(overflow,[],JSON.stringify(page.viewport())+' '+JSON.stringify(overflow))
    assert.ok(await page.$eval(prefix+'-list',e=>e.clientHeight>=90))
  }
  async function layout(theme) {
    await page.waitForSelector('html[data-theme='+theme+']')
    for (const [width,height] of [[750,520],[640,580],[390,680],[940,650],[1360,860]]) {
      await page.setViewport({width,height})
      if (width===640) {
        await page.waitForSelector('.metrics[hidden]')
        await page.click('[aria-label="状态面板"]')
      }
      await page.waitForSelector(row,{visible:true})
      await fits()
    }
    await page.mouse.move(0,0)
    const contrast=await page.$eval(panel,el=>{
      function luminance(color) {
        const [r,g,b]=color.match(/\d+/g).slice(0,3).map(n=>n/255)
          .map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4)
        return .2126*r+.7152*g+.0722*b
      }
      const nodes=el.querySelectorAll('h2,small,[role=group] button,b,.port-summary,.container-summary,span,strong,code,bdi,p,dt,dd,.snapshot-time')
      return Math.min(...Array.from(nodes,node=>{
        let bg=node
        while(getComputedStyle(bg).backgroundColor==='rgba(0, 0, 0, 0)') bg=bg.parentElement
        const a=luminance(getComputedStyle(node).color),b=luminance(getComputedStyle(bg).backgroundColor)
        return (Math.max(a,b)+.05)/(Math.min(a,b)+.05)
      }))
    })
    assert.ok(contrast>=4.5 && Number.isFinite(contrast),String(contrast))
    console.log(theme,'5 viewport sizes, min text contrast',contrast.toFixed(2))
  }

  return {fits,layout}
}
