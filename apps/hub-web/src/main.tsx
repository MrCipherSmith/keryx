import { createRoot } from 'react-dom/client';
import './i18n';
import './styles.css';
import { App } from './app/App';
import { registerServiceWorker } from './register-service-worker';
const root=document.getElementById('root');if(!root)throw new Error('Missing application root');createRoot(root).render(<App/>);
registerServiceWorker();
