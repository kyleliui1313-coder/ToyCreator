import {defineConfig} from 'vite'
import react from '@vitejs/plugin-react'
export default defineConfig({
  worker:{format:'es'},
  optimizeDeps:{exclude:['onnxruntime-web','onnxruntime-web/wasm']},
  plugins:[react()],
})
