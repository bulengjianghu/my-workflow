import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

const container = document.querySelector('#app');

if (container === null) {
  throw new Error('Renderer root element is missing.');
}

createRoot(container).render(<StrictMode />);
