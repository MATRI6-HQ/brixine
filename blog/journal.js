(() => {
  const list = document.querySelector('#blog-posts');
  const controls = document.querySelector('.post-controls');
  const reader = document.querySelector('.post-reader');
  const cards = [...list.querySelectorAll('.post-card')];
  const guides = document.querySelector('.journal-guides');
  const urls = new Set([...cards, ...guides.querySelectorAll('a')].map(link => link.href));

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.onload = resolve;
      script.onerror = reject;
      document.head.append(script);
    });
  }

  async function mountCarousel() {
    try {
      await loadScript('/blog/jquery-3.7.1.min.js');
      await loadScript('/blog/owl.carousel-2.3.4.min.js');
    } catch {
      // Leave the original horizontal list and working links in place.
      return;
    }
    const $ = window.jQuery.noConflict();
    const rail = $(list);
    const [prev, next] = controls.querySelectorAll('button');
    function sync(event) {
      // Fractional slide widths can make Owl mark an offscreen fourth card active.
      // Use the actual item index and breakpoint count for the label and keyboard focus.
      const owl = event?.relatedTarget || rail.data('owl.carousel');
      if (owl?.current() == null) return;
      const start = owl.current();
      const visible = [];
      list.querySelectorAll('.owl-item').forEach((slide, i) => {
        slide.inert = i < start || i >= start + owl.settings.items;
        slide.classList.toggle('active', !slide.inert);
        if (!slide.inert) visible.push(i + 1);
      });
      if (!visible.length) return;
      const range = visible.length === 1 ? visible[0] : visible[0] + '–' + visible.at(-1);
      controls.querySelector('span').textContent = range + ' / ' + cards.length;
    }
    rail.on('initialized.owl.carousel refreshed.owl.carousel dragged.owl.carousel translated.owl.carousel', sync);
    rail.addClass('owl-carousel').owlCarousel({
      items: 1, margin: 16, loop: false, rewind: true, slideBy: 1,
      dots: false, nav: false, autoRefresh: false, checkVisibility: false,
      smartSpeed: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 380,
      responsive: { 660: { items: 2, margin: 22 }, 1000: { items: 3, margin: 28 } }
    });
    // Owl suppresses the synthetic click after a drag. Touch browsers can
    // omit that click, leaving the next genuine tap on the old card blocked.
    const resetDrag = () => rail.find('.post-card, .post-card *').off('click.owl.core');
    list.addEventListener('pointerdown', resetDrag, true);
    list.addEventListener('keydown', resetDrag, true);
    controls.hidden = false;
    function move(direction) {
      rail.trigger(direction + '.owl.carousel');
      sync(); // Reduced motion may skip the transition event.
    }
    prev.onclick = () => move('prev');
    next.onclick = () => move('next');
    list.addEventListener('keydown', e => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      const step = e.key === 'ArrowLeft' ? -1 : 1;
      const index = (cards.indexOf(e.target.closest('.post-card')) + step + cards.length) % cards.length;
      if (cards[index].closest('.owl-item').inert) move(step < 0 ? 'prev' : 'next');
      cards[index].focus({preventScroll: true});
    });
    window.__lenis?.resize();
    window.ScrollTrigger?.refresh();
  }

  const observer = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    observer.disconnect();
    mountCarousel();
  }, {rootMargin: '700px 0px'});
  observer.observe(list);

  if (!reader.showModal) return;
  const body = reader.querySelector('.post-body');
  const close = reader.querySelector('.close-post');
  const full = reader.querySelector('.full-post');
  const copy = reader.querySelector('.copy-post');
  let request, currentUrl, resume, opener;

  // Display the canonical HTML itself, so search and the popup share one article.
  async function openArticle(link) {
    request?.abort();
    const controller = new AbortController();
    request = controller;
    currentUrl = link.href;
    full.href = currentUrl;
    full.hidden = false;
    copy.hidden = true;
    copy.textContent = 'Copy link';
    body.innerHTML = '<p role="status">Loading article…</p>';
    reader.removeAttribute('aria-labelledby');
    if (!reader.open) {
      opener = link;
      resume = window.__lenis && !window.__lenis.isStopped;
      if (resume) window.__lenis.stop();
      reader.showModal();
    }
    reader.scrollTop = 0;
    close.focus({preventScroll: true});
    try {
      const response = await fetch(currentUrl, {signal: controller.signal, mode: 'same-origin'});
      if (!response.ok) throw new Error('Article unavailable');
      const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
      const article = doc.querySelector('article.post-content');
      if (!article?.querySelector('h1')) throw new Error('Article unavailable');
      if (controller.signal.aborted) return;
      // Standalone section anchors can share IDs with homepage controls.
      for (const section of article.querySelectorAll('section[id]')) {
        section.id = 'reader-' + section.id;
      }
      for (const heading of article.querySelectorAll('h1,h2')) {
        const replacement = document.createElement(heading.tagName === 'H1' ? 'h2' : 'h3');
        if (heading.tagName === 'H1') {
          replacement.className = 'post-title';
          replacement.id = 'reader-title';
        }
        replacement.textContent = heading.textContent;
        heading.replaceWith(replacement);
      }
      body.replaceChildren(article);
      reader.setAttribute('aria-labelledby', 'reader-title');
      copy.hidden = !navigator.clipboard;
      article.tabIndex = -1;
      article.focus({preventScroll: true});
      reader.scrollTop = 0;
    } catch {
      if (controller.signal.aborted) return;
      body.innerHTML = '<p role="alert">The preview could not load. <a>Open the article here</a></p>';
      body.querySelector('a').href = currentUrl;
    }
  }

  function follow(e) {
    const link = e.target.closest('a');
    if (e.defaultPrevented || !link || link.hasAttribute('download') || !urls.has(link.href) || e.button !== 0 ||
        e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    openArticle(link);
  }
  list.addEventListener('click', follow);
  guides.addEventListener('click', follow);
  body.addEventListener('click', e => {
    if (e.target.closest('article')) follow(e);
  });
  close.onclick = () => reader.close();
  reader.addEventListener('click', e => {
    if (e.target !== reader) return;
    const box = reader.getBoundingClientRect();
    if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) reader.close();
  });
  reader.addEventListener('close', () => {
    request?.abort();
    body.replaceChildren();
    if (resume) window.__lenis.start();
    opener?.focus({preventScroll: true});
  });
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(currentUrl);
      copy.textContent = 'Copied';
    } catch {
      window.prompt('Copy article link', currentUrl);
    }
  };
})();
