// Phase 1 UI helpers: the drop zone, client-side checks, and the preview of the ingested pages.
(() => {
  const TYPES = ['dwg', 'dxf', 'pdf', 'jpg', 'jpeg', 'png'];
  const extOf = n => (n.split('.').pop() || '').toLowerCase();
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // Same rules as the server, so mistakes are caught before a 25 MB upload starts.
  function check(file, maxMb) {
    const ext = extOf(file.name);
    if (!TYPES.includes(ext)) return `“${file.name}” isn't a file type we read. Upload a DWG, DXF, PDF, JPG or PNG.`;
    if (!file.size) return `“${file.name}” is empty.`;
    if (file.size > maxMb * 1048576) return `“${file.name}” is ${(file.size / 1048576).toFixed(1)} MB. The limit is ${maxMb} MB; try a PDF export or a smaller image.`;
    return null;
  }

  function bindDrop(drop, input, onFile) {
    drop.onclick = () => input.click();
    drop.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } };
    input.onchange = () => { if (input.files[0]) onFile(input.files[0]); input.value = ''; };
    ['dragenter', 'dragover'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove('over'); }));
    drop.addEventListener('drop', e => { const f = e.dataTransfer.files[0]; if (f) onFile(f); });
  }

  // Fetch a sample plan from /fixtures as a File, for the demo buttons.
  async function sample(name) {
    const res = await fetch('fixtures/' + name);
    if (!res.ok) throw new Error('Sample not found');
    const blob = await res.blob();
    return new File([blob], name, { type: blob.type });
  }

  function pagesHTML(file) {
    return (file.pages || []).map(p => `<button type="button" class="pg${p.index === file.selected_page ? ' on' : ''}" data-page="${p.index}" aria-label="Page ${p.index + 1}">
      <img src="${esc(p.url)}" alt="" loading="lazy"><span class="mono">${p.index + 1}</span></button>`).join('');
  }

  window.PlanIngest = { check, bindDrop, sample, pagesHTML, extOf };
})();
