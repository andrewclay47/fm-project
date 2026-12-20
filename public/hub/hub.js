// Save hub: squad table sort, position filter and search. The page works without it.
(function () {
  const table = document.querySelector('table[data-squad]');
  if (!table) return;
  const tbody = table.tBodies[0];
  const rows = Array.from(tbody.rows);
  const search = document.querySelector('[data-squad-search]');
  const groupBtns = Array.from(document.querySelectorAll('.chips-row button[data-group]'));
  let group = 'All';
  const fold = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  function filter() {
    const q = search ? fold(search.value.trim()) : '';
    for (const r of rows) {
      const okGroup = group === 'All' || r.dataset.group === group;
      const okText = !q || r.dataset.name.includes(q);
      r.hidden = !(okGroup && okText);
    }
  }
  if (search) search.addEventListener('input', filter);
  for (const b of groupBtns) {
    b.addEventListener('click', () => {
      group = b.dataset.group;
      groupBtns.forEach((x) => x.classList.toggle('on', x === b));
      filter();
    });
  }

  const ths = Array.from(table.tHead.rows[0].cells);
  ths.forEach((th, i) => {
    const btn = th.querySelector('button');
    if (!btn) return;
    btn.addEventListener('click', () => {
      const numeric = th.dataset.type === 'n';
      const was = th.getAttribute('aria-sort');
      // Numbers sort high to low first, names A to Z first.
      const dir = was ? (was === 'descending' ? 'ascending' : 'descending') : (numeric ? 'descending' : 'ascending');
      ths.forEach((x) => x.removeAttribute('aria-sort'));
      th.setAttribute('aria-sort', dir);
      const sign = dir === 'ascending' ? 1 : -1;
      const val = (r) => r.cells[i].dataset.v ?? '';
      const sorted = rows.slice().sort((a, b) => {
        const va = val(a); const vb = val(b);
        if (numeric) {
          if (va === '' && vb === '') return 0;
          if (va === '') return 1; // blanks last either way
          if (vb === '') return -1;
          return (Number(va) - Number(vb)) * sign;
        }
        return va.localeCompare(vb) * sign;
      });
      sorted.forEach((r) => tbody.appendChild(r));
    });
  });
})();
