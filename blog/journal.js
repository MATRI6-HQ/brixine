(() => {
  const list = document.querySelector('#blog-posts');
  const controls = document.querySelector('.post-controls');
  const cards = [...list.querySelectorAll('.post-card')];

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
})();
