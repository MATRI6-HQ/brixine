// Home page: preloader, smooth scroll, scroll-driven scenes and the early-access form.
(() => {
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const hasGsap = !!(window.gsap && window.ScrollTrigger);

  // Title, description, SVG contents and Lab availability, in display order.
  const steps = [
    ["Upload", "DWG, PDF, JPG or PNG. Whatever your architect sent.", "<path d=\"M24 32V10m-9 9 9-9 9 9M8 30v10h32V30\"/>", true],
    ["AI reads your plan", "Rooms, sizes and openings. It asks only when it isn't sure.", "<circle cx=\"21\" cy=\"21\" r=\"12\"/><path d=\"m30 30 10 10M15 21h12M21 15v12\"/>", true],
    ["Confirm the plan", "An interactive 2D plan. Click to fix anything in seconds.", "<path d=\"M6 8h36v32H6zM6 22h16v18M22 8v8M30 22h12\"/><path d=\"m28 32 4 4 8-8\"/>", true],
    ["3D model", "Walls rise from your plan. Walk through it in the browser.", "<path d=\"M24 4 42 14v20L24 44 6 34V14zM6 14l18 10 18-10M24 24v20\"/>", false],
    ["Short survey", "Who lives here, where, budget and taste. About two minutes.", "<path d=\"M10 6h28v36H10zM16 14h16M16 22h16M16 30h10\"/>", false],
    ["Inspiration", "Style folders: Indian luxury, modern minimal and more.", "<path d=\"M6 14h14l4 4h18v22H6z\"/><path d=\"M14 30l6-6 6 6 4-4 6 6\"/>", false],
    ["Your rooms", "Click a dot on the plan to see that room, rendered in your style.", "<path d=\"M6 8h36v32H6z\"/><circle cx=\"16\" cy=\"18\" r=\"3\"/><circle cx=\"32\" cy=\"30\" r=\"3\"/><circle cx=\"30\" cy=\"16\" r=\"3\"/>", false],
    ["Edit by typing", "\"Warmer lights.\" \"Wooden floor.\" The walls never move.", "<path d=\"M8 36h12L40 16l-12-8L8 28z\"/><path d=\"M8 42h32\"/>", false],
    ["Walkthrough", "A camera flies through your home, room by room.", "<rect x=\"6\" y=\"10\" width=\"36\" height=\"28\" rx=\"3\"/><path d=\"m21 18 9 6-9 6z\"/>", false],
    ["Share and sell", "One link for buyers. You see what they viewed and liked.", "<path d=\"M18 30 30 18M14 22l-4 4a8 8 0 0 0 12 12l4-4M34 26l4-4a8 8 0 0 0-12-12l-4 4\"/>", false]
  ];
  $('.how-track').innerHTML = steps.map(([title, copy, icon, live], i) => `
    <article class="step${live ? ' live' : ''}">
      <span class="n mono">${String(i + 1).padStart(2, '0')}</span>
      <svg viewBox="0 0 48 48" width="48" height="48" aria-hidden="true">${icon}</svg>
      <h3>${title}</h3><p>${copy}</p>
      ${live ? '<a class="chip mono" href="lab.html">Live in the Lab</a>' : '<span class="chip mono">In the MVP</span>'}
    </article>`).join('');

  /* ---------- Smooth scroll ---------- */
  let lenis = null;
  if (!reduced && window.Lenis) {
    lenis = new Lenis({ lerp: 0.12, wheelMultiplier: 1, smoothWheel: true });
    window.__lenis = lenis;
    if (hasGsap) {
      lenis.on('scroll', ScrollTrigger.update);
      gsap.ticker.add(t => lenis.raf(t * 1000));
      gsap.ticker.lagSmoothing(0);
    } else {
      const raf = t => { lenis.raf(t); requestAnimationFrame(raf); };
      requestAnimationFrame(raf);
    }
  }
  const go = (target, opts = {}) => lenis ? lenis.scrollTo(target, { duration: 1.6, ...opts }) : (typeof target === 'number' ? scrollTo({ top: target, behavior: 'smooth' }) : document.querySelector(target)?.scrollIntoView({ behavior: 'smooth' }));
  $$('a[href^="#"]').forEach(a => a.addEventListener('click', e => {
    const id = a.getAttribute('href');
    if (id.length < 2 || !document.querySelector(id)) return;
    e.preventDefault(); go(id === '#top' ? 0 : id);
  }));

  /* ---------- Preloader ---------- */
  const loader = $('#loader'), pct = $('#loadPct'), bar = $('.load-bar');
  const t0 = performance.now(), minTime = reduced ? 1 : 600;
  let fontsDone = false; (document.fonts?.ready || Promise.resolve()).then(() => fontsDone = true);
  lenis?.stop();
  function tick(now) {
    const k = Math.min(1, (now - t0) / minTime), shown = fontsDone || now - t0 > 2200 ? k : Math.min(k, .9);
    const eased = 1 - Math.pow(1 - shown, 3);
    pct.textContent = String(Math.round(eased * 100)).padStart(3, '0');
    bar.style.setProperty('--p', eased);
    if (shown < 1) return requestAnimationFrame(tick);
    loader.classList.add('out');
    document.body.classList.remove('loading');
    lenis?.start();
    window.__brixineReady = true;
    dispatchEvent(new Event('brixine:ready'));
    introText();
    setTimeout(() => loader.remove(), 1200);
  }
  requestAnimationFrame(tick);

  function introText() {
    if (!hasGsap || reduced) return;
    gsap.from('.hero-title .w', { yPercent: 110, duration: 1.2, ease: 'expo.out', stagger: .07, delay: .25 });
    // CSS 'translate' animates separately from the scroll-driven 'transform', so nothing gets stuck out of place.
    document.querySelectorAll('#top .eyebrow, #top p, #top .hero-cta').forEach((el, i) => { el.style.animationDelay = (.55 + i * .1) + 's'; el.classList.add('rise-in'); });
    gsap.from('.site-head', { y: -30, opacity: 0, duration: 1, ease: 'expo.out', delay: .4 });
  }

  /* ---------- Header turns solid after the hero ---------- */
  const head = $('.site-head');
  const menu = $('.menu-toggle');
  function setMenu(open) {
    head.classList.toggle('menu-open', open);
    menu.setAttribute('aria-expanded', String(open));
    menu.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  }
  menu.addEventListener('click', () => setMenu(!head.classList.contains('menu-open')));
  $('#main-menu').addEventListener('click', e => { if (e.target.closest('a')) setMenu(false); });
  document.addEventListener('pointerdown', e => { if (!head.contains(e.target)) setMenu(false); });
  head.addEventListener('focusout', e => { if (!head.contains(e.relatedTarget)) setMenu(false); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && head.classList.contains('menu-open')) { setMenu(false); menu.focus(); }
  });
  matchMedia('(max-width: 1024px)').addEventListener('change', () => setMenu(false));
  const onScroll = () => head.classList.toggle('solid', scrollY > innerHeight * .6);
  addEventListener('scroll', onScroll, { passive: true }); onScroll();

  /* ---------- CAD crosshair ---------- */
  const ch = $('.crosshair');
  if (ch && matchMedia('(pointer:fine)').matches && !reduced) {
    const cx = ch.querySelector('.cx'), cy = ch.querySelector('.cy'), read = ch.querySelector('.read');
    let x = 0, y = 0, tx = 0, ty = 0, on = false;
    let light = false, moving = false;
    const kick = () => { if (!moving) { moving = true; requestAnimationFrame(loop); } };
    addEventListener('pointermove', e => { tx = e.clientX; ty = e.clientY; light = !!e.target.closest?.('.access'); if (!on) { on = true; ch.classList.add('on'); x = tx; y = ty; } kick(); }, { passive: true });
    addEventListener('scroll', kick, { passive: true });
    document.addEventListener('pointerleave', () => { on = false; ch.classList.remove('on'); });
    const loop = () => {
      x += (tx - x) * .22; y += (ty - y) * .22;
      cx.style.transform = `translate3d(${x}px,0,0)`; cy.style.transform = `translate3d(0,${y}px,0)`;
      read.style.transform = `translate3d(${x + 12}px,${y + 10}px,0)`;
      read.textContent = `X ${String(Math.round(x)).padStart(4, '0')}  Y ${String(Math.round(y + scrollY)).padStart(5, '0')}`;
      ch.classList.toggle('light', light);
      if (Math.abs(tx - x) + Math.abs(ty - y) > .3) requestAnimationFrame(loop); else moving = false;
    };
  }

  /* ---------- Split manifesto into words ---------- */
  const words = $('.reveal-words');
  if (words) {
    const wrap = node => {
      [...node.childNodes].forEach(n => {
        if (n.nodeType === 3) {
          const frag = document.createDocumentFragment();
          n.textContent.split(/(\s+)/).forEach(part => {
            if (!part) return;
            if (/^\s+$/.test(part)) frag.append(part);
            else { const s = document.createElement('span'); s.className = 'wd'; s.textContent = part; frag.append(s); }
          });
          n.replaceWith(frag);
        } else if (n.nodeType === 1) wrap(n);
      });
    };
    wrap(words);
  }

  // Fetch the second renderer only when the drawing comes into range.
  let scanProgress = reduced ? .42 : 0;
  const scan = $('.scan');
  const loadScan = async () => {
    await import('./planscan.js');
    window.PlanScan?.set(scanProgress);
  };
  new IntersectionObserver(([entry], observer) => {
    if (entry.isIntersecting) { observer.disconnect(); loadScan(); }
  }, { rootMargin: '100% 0px' }).observe(scan);

  /* ---------- Scroll scenes ---------- */
  if (hasGsap && !reduced) {
    gsap.registerPlugin(ScrollTrigger);

    // Manifesto: words light up one by one.
    const wds = $$('.reveal-words .wd');
    gsap.to(wds, { opacity: 1, ease: 'none', stagger: .5, scrollTrigger: { trigger: '.reveal-words', start: 'top 80%', end: 'bottom 50%', scrub: .5 } });
    $$('.mf-foot i').forEach((line, i) => gsap.fromTo(line, { '--k': 0 }, { '--k': 1, ease: 'none', scrollTrigger: { trigger: '.mf-foot', start: 'top 92%', end: 'top 60%', scrub: .6 } }));
    gsap.from('.mf-side > *', { y: 30, opacity: 0, stagger: .1, duration: 1, ease: 'expo.out', scrollTrigger: { trigger: '.manifesto', start: 'top 70%' } });

    // Plan-to-home scan (the drawing and model live in js/planscan.js).
    ScrollTrigger.create({ trigger: '.scan', start: 'top top', end: 'bottom bottom', scrub: true,
      onUpdate: s => { scanProgress = s.progress; window.PlanScan?.set(scanProgress); } });
    gsap.from('.scan-head > *', { y: 50, opacity: 0, stagger: .12, duration: 1.1, ease: 'expo.out', scrollTrigger: { trigger: '.scan', start: 'top 70%' } });

    // Smaller screens use normal document flow, including after rotation.
    gsap.matchMedia().add('(min-width: 1025px) and (min-height: 680px)', () => {
      const track = $('.how-track'), meter = $('.how-meter');
      gsap.to(track, { x: () => Math.min(0, track.parentElement.clientWidth - track.scrollWidth), ease: 'none',
        scrollTrigger: { trigger: '.how', start: 'top top', end: 'bottom bottom', scrub: .8, invalidateOnRefresh: true,
          onUpdate: s => meter.style.setProperty('--m', s.progress.toFixed(4)) } });
      gsap.from('.step', { y: 60, opacity: 0, stagger: .06, duration: 1.1, ease: 'expo.out',
        scrollTrigger: { trigger: '.how', start: 'top 60%' } });
    });
    gsap.from('.how-head > *', { y: 40, opacity: 0, stagger: .1, duration: 1, ease: 'expo.out', scrollTrigger: { trigger: '.how', start: 'top 70%' } });

    // Who: cards rise, headline slides.
    gsap.from('.who-head > *', { y: 60, opacity: 0, stagger: .12, duration: 1.2, ease: 'expo.out', scrollTrigger: { trigger: '.who', start: 'top 75%' } });
    gsap.from('.who-grid article', { y: 90, opacity: 0, stagger: .1, duration: 1.2, ease: 'expo.out', scrollTrigger: { trigger: '.who-grid', start: 'top 85%' } });

    // Vision: roadmap rows draw in.
    $$('.road li').forEach(li => {
      gsap.from(li, { y: 32, opacity: 0, duration: 1.2, ease: 'expo.out', scrollTrigger: { trigger: li, start: 'top 85%' } });
    });
    gsap.from('.vision-head > *', { y: 50, opacity: 0, stagger: .1, duration: 1.1, ease: 'expo.out', scrollTrigger: { trigger: '.vision', start: 'top 70%' } });

    // Early access: the paper sheet rises like a curtain.
    gsap.fromTo('.access', { clipPath: 'inset(12% 6% 0% 6% round 28px)' }, { clipPath: 'inset(0% 0% 0% 0% round 0px)', ease: 'none', scrollTrigger: { trigger: '.access', start: 'top bottom', end: 'top 20%', scrub: .8 } });
    gsap.from('.sheet', { y: 120, opacity: 0, duration: 1.4, ease: 'expo.out', scrollTrigger: { trigger: '.access', start: 'top 55%' } });
    gsap.from('.access-copy > *', { y: 40, opacity: 0, stagger: .08, duration: 1.1, ease: 'expo.out', scrollTrigger: { trigger: '.access', start: 'top 55%' } });

    // Footer wordmark: letters rise from the line one after another.
    gsap.from('.foot-word span', { yPercent: 105, stagger: .09, ease: 'power2.out', scrollTrigger: { trigger: '.foot', start: 'top 92%', end: 'bottom bottom', scrub: .5 } });

    addEventListener('load', () => ScrollTrigger.refresh());
  } else {
    $$('.reveal-words .wd').forEach(w => w.style.opacity = 1);
  }

  /* ---------- Early-access form ---------- */
  const form = $('#leadForm'), msg = form.querySelector('.form-msg');
  const say = (text, kind = '') => { msg.textContent = text; msg.className = 'form-msg ' + kind; };
  // The lead form is the homepage's only Supabase consumer.
  let contactClient;
  function loadContact() {
    if (!contactClient) {
      // The bundled SDK exports a classic script global.
      contactClient = new Promise((resolve, reject) => {
        const sdk = document.createElement('script');
        sdk.src = 'vendor/supabase.min.js';
        sdk.onload = resolve;
        sdk.onerror = reject;
        document.head.append(sdk);
      }).then(() => import('./supa.js')).then(() => window.Brixine)
        .catch(error => { contactClient = null; throw error; });
    }
    return contactClient;
  }
  // Focusing the form also wakes the API (free plan sleeps) so sending is quick.
  form.addEventListener('focusin', () => loadContact().then(B => B.cfg.apiBase && B.apiHealth()).catch(() => {}), { once: true });
  form.consent.addEventListener('change', () => form.consent.closest('.check').classList.remove('bad'));
  form.addEventListener('input', e => { e.target.closest('.field')?.classList.remove('bad'); if (msg.classList.contains('bad')) say(''); });
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    data.wants_demo = form.wants_demo.checked;
    data.consent = form.consent.checked;
    data.captchaHost = form.querySelector('.captcha-slot');
    if (data.website) return say('Thanks!', 'good'); // bot trap
    const bad = [];
    if (!data.name?.trim()) bad.push('name');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(data.email?.trim() || '')) bad.push('email');
    bad.forEach(n => form[n].closest('.field').classList.add('bad'));
    if (bad.length) { say(bad.includes('email') ? 'Please add your name and a valid email.' : 'Please add your name.', 'bad'); form[bad[0]].focus(); return; }
    if (!data.consent) { form.consent.closest('.check').classList.add('bad'); say('Please tick the box to agree to the privacy notice.', 'bad'); form.consent.focus(); return; }
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true; say('Sending…');
    try {
      const Brixine = await loadContact();
      const r = await Brixine.submitLead(data, 'home');
      form.classList.add('sent');
      say(r.demo ? 'Saved in demo mode (Supabase not connected yet).' : `Thanks, ${data.name.trim().split(' ')[0]}. We'll be in touch soon.`, 'good');
      form.querySelectorAll('input:not([type=checkbox]),textarea,select').forEach(el => el.value = '');
      form.wants_demo.checked = false; form.consent.checked = false;
      Brixine.contact({ name: data.name, email: data.email, role: data.role, phone: data.phone });
    } catch (err) {
      console.error('Lead not saved:', err);
      say("Couldn't send: " + (window.Brixine?.explain(err) || 'Check your connection and reload the page.'), 'bad');
    } finally { btn.disabled = false; }
  });

  /* ---------- Footer bits ---------- */
  $('#yr').textContent = new Date().getFullYear();
  const mail = window.BRIXINE_CONFIG.contactEmail;
  if (mail) { const a = $('#mailLink'); a.href = 'mailto:' + mail; a.textContent = mail; }
})();
