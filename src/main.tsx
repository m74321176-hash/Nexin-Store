import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const preventDefault = (e: Event) => {
    e.preventDefault();
  };

  document.addEventListener('gesturestart', preventDefault, {passive: false});
  document.addEventListener('gesturechange', preventDefault, {passive: false});
  document.addEventListener('gestureend', preventDefault, {passive: false});

  document.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length > 1) {
        e.preventDefault();
      }
    },
    {passive: false},
  );

  document.addEventListener(
    'touchmove',
    (e) => {
      if (e.touches.length > 1) {
        e.preventDefault();
      }
    },
    {passive: false},
  );

  window.addEventListener(
    'wheel',
    (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
      }
    },
    {passive: false},
  );

  window.addEventListener('keydown', (e) => {
    if (
      (e.ctrlKey || e.metaKey) &&
      (e.key === '+' ||
        e.key === '=' ||
        e.key === '-' ||
        e.key === '_' ||
        e.key === '0' ||
        e.code === 'NumpadAdd' ||
        e.code === 'NumpadSubtract' ||
        e.code === 'Numpad0')
    ) {
      e.preventDefault();
    }
  });
}

createRoot(document.getElementById('root')!).render(<App />);
