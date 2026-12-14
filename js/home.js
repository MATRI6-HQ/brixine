// Home page: preloader, smooth scroll, scroll-driven scenes and the early-access form.
(() => {
  const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const hasGsap = !!(window.gsap && window.ScrollTrigger);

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
  const t0 = performance.now(), minTime = reduced ? 200 : 1700;
  let fontsDone = false; (document.fonts?.ready || Promise.resolve()).then(() => fontsDone = true);
  lenis?.stop();
  function tick(now) {
    const k = Math.min(1, (now - t0) / minTime), shown = fontsDone ? k : Math.min(k, .9);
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

  /* ---------- Scroll scenes ---------- */
  if (hasGsap && !reduced) {
    gsap.registerPlugin(ScrollTrigger);

    // Manifesto: words light up one by one.
    const wds = $$('.reveal-words .wd');
    gsap.to(wds, { opacity: 1, ease: 'none', stagger: .5, scrollTrigger: { trigger: '.reveal-words', start: 'top 80%', end: 'bottom 50%', scrub: .5 } });
    $$('.mf-foot i').forEach((line, i) => gsap.fromTo(line, { '--k': 0 }, { '--k': 1, ease: 'none', scrollTrigger: { trigger: '.mf-foot', start: 'top 92%', end: 'top 60%', scrub: .6 } }));
    gsap.from('.mf-side > *', { y: 30, opacity: 0, stagger: .1, duration: 1, ease: 'expo.out', scrollTrigger: { trigger: '.manifesto', start: 'top 70%' } });

    // Plan-to-home scan.
    const frame = $('.scan-frame');
    ScrollTrigger.create({ trigger: '.scan', start: 'top top', end: 'bottom bottom', scrub: true,
      onUpdate: s => frame.style.setProperty('--s', gsap.parseEase('power1.inOut')(s.progress).toFixed(4)) });
    gsap.fromTo('.scan-frame', { clipPath: 'inset(18% 22% 18% 22%)' }, { clipPath: 'inset(0% 0% 0% 0%)', ease: 'none', scrollTrigger: { trigger: '.scan', start: 'top 90%', end: 'top top', scrub: .8 } });
    gsap.from('.scan-head > *', { y: 50, opacity: 0, stagger: .12, duration: 1.1, ease: 'expo.out', scrollTrigger: { trigger: '.scan', start: 'top 70%' } });

    // How it works: vertical scroll drives a horizontal track.
    const track = $('.how-track'), meter = $('.how-meter');
    const dist = () => Math.max(0, track.scrollWidth - innerWidth);
    gsap.to(track, { x: () => -dist(), ease: 'none', scrollTrigger: { trigger: '.how', start: 'top top', end: 'bottom bottom', scrub: .8, invalidateOnRefresh: true,
      onUpdate: s => meter.style.setProperty('--m', s.progress.toFixed(4)) } });
    gsap.from('.step', { y: 60, opacity: 0, stagger: .06, duration: 1.1, ease: 'expo.out', scrollTrigger: { trigger: '.how', start: 'top 60%' } });
    gsap.from('.how-head > *', { y: 40, opacity: 0, stagger: .1, duration: 1, ease: 'expo.out', scrollTrigger: { trigger: '.how', start: 'top 70%' } });

    // Who: cards rise, headline slides.
    gsap.from('.who-head > *', { y: 60, opacity: 0, stagger: .12, duration: 1.2, ease: 'expo.out', scrollTrigger: { trigger: '.who', start: 'top 75%' } });
    gsap.from('.who-grid article', { y: 90, opacity: 0, stagger: .1, duration: 1.2, ease: 'expo.out', scrollTrigger: { trigger: '.who-grid', start: 'top 85%' } });

    // Vision: roadmap rows draw in.
    $$('.road li').forEach(li => {
      gsap.from(li, { x: 60, opacity: 0, duration: 1.2, ease: 'expo.out', scrollTrigger: { trigger: li, start: 'top 85%' } });
    });
    gsap.from('.vision-head > *', { y: 50, opacity: 0, stagger: .1, duration: 1.1, ease: 'expo.out', scrollTrigger: { trigger: '.vision', start: 'top 70%' } });

    // Early access: the paper sheet rises like a curtain.
    gsap.fromTo('.access', { clipPath: 'inset(12% 6% 0% 6% round 28px)' }, { clipPath: 'inset(0% 0% 0% 0% round 0px)', ease: 'none', scrollTrigger: { trigger: '.access', start: 'top bottom', end: 'top 20%', scrub: .8 } });
    gsap.from('.sheet', { y: 120, rotate: -2.5, opacity: 0, duration: 1.4, ease: 'expo.out', scrollTrigger: { trigger: '.access', start: 'top 55%' } });
    gsap.from('.access-copy > *', { y: 40, opacity: 0, stagger: .08, duration: 1.1, ease: 'expo.out', scrollTrigger: { trigger: '.access', start: 'top 55%' } });

    gsap.from('.foot-top > *, .foot-cols nav', { y: 30, opacity: 0, stagger: .08, duration: 1, ease: 'expo.out', scrollTrigger: { trigger: '.foot', start: 'top 80%' } });

    addEventListener('load', () => ScrollTrigger.refresh());
  } else {
    $$('.reveal-words .wd').forEach(w => w.style.opacity = 1);
  }

  /* ---------- Early-access form ---------- */
  const form = $('#leadForm'), msg = form.querySelector('.form-msg');
  const say = (text, kind = '') => { msg.textContent = text; msg.className = 'form-msg ' + kind; };
  form.addEventListener('input', e => { e.target.closest('.field')?.classList.remove('bad'); if (msg.classList.contains('bad')) say(''); });
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    data.wants_demo = form.wants_demo.checked;
    if (data.website) return say('Thanks!', 'good'); // bot trap
    const bad = [];
    if (!data.name?.trim()) bad.push('name');
    if (!Brixine.emailOk(data.email?.trim())) bad.push('email');
    bad.forEach(n => form[n].closest('.field').classList.add('bad'));
    if (bad.length) { say(bad.includes('email') ? 'Please add your name and a valid email.' : 'Please add your name.', 'bad'); form[bad[0]].focus(); return; }
    const btn = form.querySelector('button[type=submit]');
    btn.disabled = true; say('Sending…');
    try {
      const r = await Brixine.submitLead(data, 'home');
      form.classList.add('sent');
      say(r.demo ? 'Saved in demo mode (Supabase not connected yet).' : `Thanks, ${data.name.trim().split(' ')[0]}. We'll be in touch soon.`, 'good');
      form.querySelectorAll('input:not([type=checkbox]),textarea,select').forEach(el => el.value = '');
      form.wants_demo.checked = false;
      try { localStorage.setItem('brixine-contact', JSON.stringify({ name: data.name, email: data.email, role: data.role, phone: data.phone })); } catch {}
    } catch (err) {
      console.error('Lead not saved:', err);
      say("Couldn't send: " + Brixine.explain(err), 'bad');
    } finally { btn.disabled = false; }
  });

  /* ---------- Footer bits ---------- */
  $('#yr').textContent = new Date().getFullYear();
  const mail = Brixine.cfg.contactEmail;
  if (mail) { const a = $('#mailLink'); a.href = 'mailto:' + mail; a.textContent = mail; }
})();
