import {createRoot} from 'react-dom/client'
import './desktop.css'
import {initializeTheme} from './theme'
import Creator from './CreatorPage'
import {startSplash} from './splash'
const finishBoot = startSplash()
initializeTheme()
createRoot(document.getElementById('root')!).render(<Creator onReady={finishBoot}/>)
