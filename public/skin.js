/* ============================================================
   SKIN NOËL / CLASSIQUE — partagé par le jeu, /admin et /preview.
   À charger dans le <head> (sans defer) pour éviter un flash de l'ancien thème.
   Choix mémorisé par navigateur (localStorage, clé rafale_skin), commun aux 3 pages.
   Après les fêtes : mettre SKIN_DEFAUT à 'classique'.
   ============================================================ */
(function () {
  const SKIN_DEFAUT = 'noel';
  const root = document.documentElement;
  try { root.dataset.skin = localStorage.getItem('rafale_skin') || SKIN_DEFAUT; }
  catch (e) { root.dataset.skin = SKIN_DEFAUT; }

  // guirlande, neige et bouton de bascule, ajoutés une fois la page chargée
  document.addEventListener('DOMContentLoaded', () => {
    const garland = document.createElement('div');
    garland.className = 'garland';
    garland.setAttribute('aria-hidden', 'true');
    garland.innerHTML = '<i></i>'.repeat(40);

    const snow = document.createElement('div');
    snow.className = 'snow';
    snow.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 45; i++) {
      const f = document.createElement('span');
      f.textContent = Math.random() < .3 ? '❄' : '•';
      f.style.left = Math.random() * 100 + 'vw';
      f.style.fontSize = (8 + Math.random() * 14) + 'px';
      f.style.animationDuration = (8 + Math.random() * 12) + 's';
      f.style.animationDelay = (-Math.random() * 20) + 's';
      f.style.setProperty('--drift', (Math.random() * 80 - 40) + 'px');
      snow.appendChild(f);
    }

    const btn = document.createElement('button');
    btn.className = 'skin-toggle';
    btn.id = 'skinToggle';
    const label = () => { btn.textContent = root.dataset.skin === 'noel' ? '⚡ Thème classique' : '🎄 Thème Noël'; };
    btn.onclick = () => {
      root.dataset.skin = root.dataset.skin === 'noel' ? 'classique' : 'noel';
      try { localStorage.setItem('rafale_skin', root.dataset.skin); } catch (e) {}
      label();
    };
    label();

    document.body.prepend(garland, snow, btn);
  });
})();
