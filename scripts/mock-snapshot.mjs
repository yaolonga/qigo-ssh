// A desktop bridge with explicit control of each response. Treat terminal
// input, generic commands and any query other than the selected one as errors.
export async function mockSnapshot(page,command) {
  await page.evaluateOnNewDocument(command=>{
    window.isTauri=true
    const m=window.mock={samples:0,callbacks:[],sessions:[],requests:[],pending:[],unexpected:[]}
    const hosts=['Alpha','Beta'].map(name=>({
      id:name,name,username:'demo',host:name+'.invalid',port:22,group:'演示',tags:[],
      auth:'key',keyPath:'/demo/unused',mcp:false,fingerprint:'SHA256:'+'A'.repeat(43),
    }))
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}}
    window.__TAURI_INTERNALS__={
      transformCallback(cb){return m.callbacks.push(cb)-1},
      async invoke(name,args) {
        switch (name) {
          case 'get_settings':return {fontSize:14,fontFamily:'default',theme:'dark',scrollback:1000,cursorStyle:'block',cursorBlink:true}
          case 'list_servers':return hosts
          case 'forward_statuses':case 'list_snippets':return []
          case 'plugin:event|listen':return args.handler
          case 'plugin:event|unlisten':case 'terminal_resize':case 'disconnect':return
          case 'connect':
            m.sessions.push(args.sessionId)
            if (m.delayLogin) {
              m.delayLogin=false
              await new Promise(ok=>m.login=ok)
            }
            return hosts.find(h=>h.id===args.id)
          case 'list_files':return {files:[],path:'/demo',truncated:false}
          case 'get_status':m.samples++;return {timestamp:Date.now(),cpu:10,memoryUsed:1,memoryTotal:4,diskUsed:2,diskTotal:10,
            load:[1,1,1],uptime:900,changes:[],high:[false,false,false],historyError:null,alertError:null}
          case 'metric_history':return {start:1,end:100,count:0,series:null}
          case command:
            m.requests.push(args)
            return new Promise((ok,fail)=>m.pending.push({ok,fail}))
          default:m.unexpected.push(name);throw Error('unexpected IPC')
        }
      },
    }
  },command)
}
