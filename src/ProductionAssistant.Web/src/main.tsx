import React from 'react'
import ReactDOM from 'react-dom/client'
import '@fontsource-variable/inter'
import '@fontsource-variable/noto-sans-sc'
import { App } from './app/App'
import './typography.css'
import './operation-sidebar.css'
import './field-pill.css'
import './styles/shadcn-shell.css'

performance.mark('module-entry')
ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>)
