import './global.css';
import { Navigation } from './app/Navigation';
import { useAppLanguage } from './i18n/useLanguage';

export default function App() {
  const language = useAppLanguage();
  // A new language draws the whole app again: every text, on every screen.
  return language ? <Navigation key={language} /> : null;
}
