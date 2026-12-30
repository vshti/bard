import { mount } from 'svelte';
import App from './App.svelte';
import './ui/app.css';
import './ui/eInk.css';

const target = document.getElementById('app')!;
// Plan 2.3: the Windows app's small player at the tray. MODE is a constant, so other builds drop it.
if ((import.meta.env.MODE === 'windows' || import.meta.env.MODE === 'windows-demo') && location.search === '?tray') {
  void import('./platform/tauri/tray/page').then(({ openTray }) => openTray(target));
} else {
  mount(App, { target });
}
