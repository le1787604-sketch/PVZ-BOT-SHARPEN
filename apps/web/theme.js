(() => {
 const root=document.documentElement;
 let saved;try{saved=localStorage.getItem('pricehunter-theme');}catch{}
 let theme=['light','dark'].includes(saved)?saved:(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');
 root.dataset.theme=theme;
 document.addEventListener('DOMContentLoaded',()=>{
  const button=document.querySelector('#theme-toggle');
  const paint=()=>{const dark=theme==='dark';root.dataset.theme=theme;button.setAttribute('aria-pressed',String(dark));button.setAttribute('aria-label',dark?'Chuyển sang chế độ sáng':'Chuyển sang chế độ tối');button.innerHTML=dark?'☀ <span>Chế độ sáng</span>':'☾ <span>Chế độ tối</span>';};
  button.addEventListener('click',()=>{theme=theme==='dark'?'light':'dark';try{localStorage.setItem('pricehunter-theme',theme);}catch{}paint();});paint();
 });
})();
