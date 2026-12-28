import { mount } from 'svelte';
import App from './App.svelte';
import './ui/app.css';
import './ui/eInk.css';

export default mount(App, { target: document.getElementById('app')! });
