/* DSdemo Web Shell
 * 只补官方前端在浏览器里缺的部分，不改 DSdemo 的界面与逻辑：
 *  1. 桌面端顶栏没有通话/朗读入口 → 补两个与官方同尺寸的圆钮
 *  2. 顶栏喇叭图标按修正后的线稿重绘（官方 SpeakerOff 路径断裂）
 *  3. 通话里的摄像头依赖 Android 原生层 → 用 getUserMedia 做全屏取景（不镜像）
 *  4. 链接导入被 OBS 的 CORS 拦住 → fetch 失败时自动走同源 /api/fetch 代理
 *  5. 大文件导入时给一个进度提示，避免看起来"卡在 0%"
 *  6. 首次触摸时解锁音频（speechSynthesis / AudioContext），否则系统语音可能没声音
 */
(function () {
  'use strict'

  var isMobile = function () {
    return window.matchMedia('(max-width: 768px)').matches
  }

  function autoReadState() {
    var btn = document.querySelector('[data-auto-read]')
    if (btn) return btn.getAttribute('data-auto-read') === 'on'
    try {
      return localStorage.getItem('dsdemo:auto-read') === '1'
    } catch (error) {
      return false
    }
  }

  function syncSpeakerIcons() {
    var enabled = autoReadState()
    var mine = document.querySelector('#ds-web-actions [data-act="speaker"]')
    if (!mine) return
    var want = enabled ? 'on' : 'off'
    if (mine.getAttribute('data-ds-icon') !== want) {
      mine.setAttribute('data-ds-icon', want)
      mine.setAttribute('aria-pressed', enabled ? 'true' : 'false')
    }
    var map = { '语音通话': 'phone', '开启新对话': 'newchat', '打开边栏': 'menu', '收起边栏': 'menu' }
    var labels = Object.keys(map)
    for (var i = 0; i < labels.length; i += 1) {
      var list = document.querySelectorAll('button[aria-label="' + labels[i] + '"]')
      for (var j = 0; j < list.length; j += 1) {
        if (list[j].closest('#ds-web-actions')) continue
        if (list[j].getAttribute('data-ds-native-icon') !== map[labels[i]]) {
          list[j].setAttribute('data-ds-native-icon', map[labels[i]])
        }
      }
    }
  }

  /* ───────── 桌面端补入口 ───────── */
  function buildToolbar() {
    if (document.getElementById('ds-web-actions')) return
    var bar = document.createElement('div')
    bar.id = 'ds-web-actions'
    bar.innerHTML = [
      '<button type="button" data-act="call" data-ds-native-icon="phone" aria-label="语音通话" title="语音通话"></button>',
      '<button type="button" data-act="speaker" data-ds-native-icon="speaker" aria-label="自动朗读" title="自动朗读"><span class="sr-only">自动朗读</span></button>',
    ].join('')
    document.body.appendChild(bar)

    bar.addEventListener('click', function (event) {
      var btn = event.target.closest('button[data-act]')
      if (!btn) return
      if (btn.dataset.act === 'call') {
        if (typeof window.__dsStartCall === 'function') window.__dsStartCall()
      } else if (btn.dataset.act === 'speaker') {
        if (typeof window.__dsToggleSpeaker === 'function') window.__dsToggleSpeaker()
      }
    })

    var sync = function () {
      bar.classList.toggle('is-hidden', isMobile())
    }
    window.addEventListener('resize', sync)
    sync()
    syncSpeakerIcons()
  }

  /* ───────── 音频解锁：系统语音 / 音频播放 ───────── */
  var audioUnlocked = false
  function unlockAudio() {
    if (audioUnlocked) return
    audioUnlocked = true
    try {
      var Ctor = window.AudioContext || window.webkitAudioContext
      if (Ctor) {
        var ctx = new Ctor()
        if (ctx.state === 'suspended' && ctx.resume) ctx.resume()
        window.__dsWebAudioCtx = ctx
      }
    } catch (error) {
      /* 忽略 */
    }
    try {
      if ('speechSynthesis' in window) {
        window.speechSynthesis.getVoices()
        window.speechSynthesis.onvoiceschanged = function () {
          window.speechSynthesis.getVoices()
        }
        var utterance = new SpeechSynthesisUtterance(' ')
        utterance.volume = 0
        utterance.lang = 'zh-CN'
        window.speechSynthesis.speak(utterance)
      }
    } catch (error) {
      /* 忽略 */
    }
  }

  /* ───────── 链接导入：跨域归档直接走同源代理（OBS/对象存储通常没有 CORS 头） ───────── */
  var nativeFetch = window.fetch ? window.fetch.bind(window) : null
  if (nativeFetch) {
    var isArchiveHost = function (url) {
      return /\.zip(\?|$)/i.test(url) || /(obs|cos|oss|s3|amazonaws|myhuaweicloud|aliyuncs|r2\.dev|blob\.core)/i.test(url)
    }
    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || ''
      var method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase()
      var sameOrigin = url.indexOf(location.origin) === 0 || url.charAt(0) === '/'
      var isApiHost = /api\.deepseek\.com|localhost|127\.0\.0\.1/.test(url)
      var isStaticHost = /\.github\.io$/i.test(location.hostname)
      if (!isStaticHost && method === 'GET' && !sameOrigin && !isApiHost && /^https?:/i.test(url) && isArchiveHost(url)) {
        var proxied = location.origin + '/api/fetch?url=' + encodeURIComponent(url)
        var attempt = function (left) {
          return nativeFetch(proxied, init).catch(function (error) {
            if (left > 1) {
              return new Promise(function (resolve) { setTimeout(resolve, 400) }).then(function () {
                return attempt(left - 1)
              })
            }
            return nativeFetch(input, init)
          })
        }
        return attempt(2)
      }
      return nativeFetch(input, init).catch(function (error) {
        if (method !== 'GET' || sameOrigin || isApiHost || !/^https?:/i.test(url)) throw error
        return nativeFetch(location.origin + '/api/fetch?url=' + encodeURIComponent(url), init)
      })
    }
  }

  /* ───────── 大文件导入提示 ───────── */
  var importHint = null
  var importHintTimer = 0

  function showImportHint(bytes) {
    hideImportHint()
    var size = (bytes / (1024 * 1024)).toFixed(0) + ' MB'
    importHint = document.createElement('div')
    importHint.id = 'ds-import-hint'
    importHint.innerHTML =
      '<span class="ds-import-hint__spinner"></span>' +
      '<span>正在处理 ' + size + ' 归档：确认后开始解压导入，大文件首次导入需要十几秒，请勿退出</span>'
    document.body.appendChild(importHint)
    var started = Date.now()
    importHintTimer = window.setInterval(function () {
      var text = document.body.innerText || ''
      if (/已导入|导入失败|导入完成/.test(text) || Date.now() - started > 180000) hideImportHint()
    }, 800)
  }

  function hideImportHint() {
    window.clearInterval(importHintTimer)
    importHintTimer = 0
    if (importHint && importHint.parentElement) importHint.parentElement.removeChild(importHint)
    importHint = null
  }

  function watchImport() {
    document.addEventListener(
      'change',
      function (event) {
        var input = event.target
        if (!input || input.type !== 'file' || !input.files || !input.files[0]) return
        var file = input.files[0]
        if (file.size > 20 * 1024 * 1024) showImportHint(file.size)
      },
      true
    )
  }

  /* ───────── 通话中的全屏摄像头 ───────── */
  var cam = { stream: null, video: null, active: false }

  function setHintText(text) {
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null)
    var node
    while ((node = walker.nextNode())) {
      var value = node.nodeValue || ''
      if (value.indexOf('正在连接相机') >= 0 || value.indexOf('摄像头已打开') >= 0 || value.indexOf('摄像头已关闭') >= 0) {
        node.nodeValue = text
      }
    }
  }

  function stopCamera() {
    if (!cam.active) return
    cam.active = false
    if (cam.stream) cam.stream.getTracks().forEach(function (track) { track.stop() })
    cam.stream = null
    if (cam.video) {
      if (cam.video.parentElement) cam.video.parentElement.removeChild(cam.video)
      cam.video.srcObject = null
    }
    cam.video = null
    document.documentElement.classList.remove('ds-web-cam')
    setHintText('摄像头已关闭')
  }

  function startCamera() {
    if (cam.active) return
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
      .then(function (stream) {
        cam.stream = stream
        var video = document.createElement('video')
        video.autoplay = true
        video.muted = true
        video.playsInline = true
        video.srcObject = stream
        video.id = 'ds-web-cam'
        document.body.appendChild(video)
        cam.video = video
        cam.active = true
        document.documentElement.classList.add('ds-web-cam')
        window.setTimeout(function () { setHintText('摄像头已打开（网页取景）') }, 260)
      })
      .catch(function (error) {
        console.warn('[ds-web] 摄像头不可用', error && error.name)
        setHintText('无法打开摄像头：' + ((error && error.name) || '未知错误'))
      })
  }

  function toggleCamera() {
    if (cam.active) stopCamera()
    else startCamera()
  }

  document.addEventListener(
    'click',
    function (event) {
      var btn = event.target.closest('button')
      if (!btn) return
      var label = (btn.getAttribute('aria-label') || btn.title || btn.textContent || '').trim()
      if (label.indexOf('摄像头') >= 0) {
        window.setTimeout(toggleCamera, 120)
      } else if (label.indexOf('挂断') >= 0) {
        stopCamera()
      } else {
        var zoom = label.match(/^(\d+)\s*×$/)
        if (zoom) {
          var scale = Math.min(10, Number(zoom[1]))
          if (cam.video) cam.video.style.transform = 'scale(' + scale + ')'
          // 让官方状态也跟着走（它的高亮只认自己的 zoom）
          if (typeof window.__dsCallAction === 'function') {
            try { window.__dsCallAction('zoom:' + scale) } catch (error) { /* 忽略 */ }
          }
          markZoomChip(btn)
        }
      }
    },
    true
  )

  setInterval(function () {
    if (!cam.active) return
    var screen = document.querySelector('[class*="screen-"]')
    if (!screen || document.body.innerText.indexOf('语音通话') < 0) stopCamera()
  }, 1200)

  function markZoomChip(btn) {
    var chips = document.querySelectorAll('button')
    for (var i = 0; i < chips.length; i += 1) {
      if (chips[i].getAttribute('data-ds-zoom-active') === '1') chips[i].removeAttribute('data-ds-zoom-active')
    }
    btn.setAttribute('data-ds-zoom-active', '1')
  }

  /* 冷启动预热：第一次链接导入/下载不再失败 */
  function warmProxy() {
    if (/\.github\.io$/i.test(location.hostname)) return
    try {
      fetch(location.origin + '/api/fetch?url=' + encodeURIComponent('https://www.example.com/'), { method: 'GET' }).catch(function () {})
    } catch (error) {
      /* 忽略 */
    }
  }

  /* 第三方接口：把 .../v1 归一化成根地址，并给 seekapi 预设协议/模型 */
  function normalizeApiSettings() {
    try {
      var origin = localStorage.getItem('chat-demo:api-origin')
      if (!origin) return false
      var cleaned = origin.trim().replace(/\/+$/, '').replace(/\/v1$/i, '')
      var changed = cleaned !== origin
      if (changed) localStorage.setItem('chat-demo:api-origin', cleaned)
      var host = ''
      try { host = new URL(cleaned).host } catch (error) { host = '' }
      if (/seekapi\.cc$/i.test(host)) {
        if (localStorage.getItem('chat-demo:api-protocol') !== 'openai') {
          localStorage.setItem('chat-demo:api-protocol', 'openai')
          changed = true
        }
        if (!localStorage.getItem('chat-demo:model-override')) {
          localStorage.setItem('chat-demo:model-override', 'deepseek-v4-pro')
          changed = true
        }
      }
      return changed
    } catch (error) {
      return false
    }
  }

  function boot() {
    buildToolbar()
    watchImport()
    warmProxy()
    if (normalizeApiSettings() && !sessionStorage.getItem('ds-origin-reloaded')) {
      sessionStorage.setItem('ds-origin-reloaded', '1')
      location.reload()
      return
    }
    window.setInterval(syncSpeakerIcons, 1200)
    document.addEventListener('pointerdown', unlockAudio, { capture: true, passive: true })
    document.addEventListener('touchstart', unlockAudio, { capture: true, passive: true })
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot)
  else boot()
})()
