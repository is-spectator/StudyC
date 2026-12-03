import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Independent local services. Production uses the exact Nginx allowlist;
// this dev proxy does not change cookie, CSRF, or Origin requirements.
const proxy = {
  '/v1/study/': { target: 'http://127.0.0.1:8790', changeOrigin: false },
  '/v1': { target: 'http://127.0.0.1:8789', changeOrigin: false },
};
const localProxy = process.env.STUDYC_LOCAL_ACCEPTANCE === '1'
  ? { '/v1': { target: `http://127.0.0.1:${localApiPort()}`, changeOrigin: false } } : proxy;
function localApiPort() {
  const value = process.env.STUDYC_LOCAL_PORT;
  if (value === undefined) return process.env.STUDYC_SLIM === '1' ? 18791 : 18790;
  if (!/^[1-9]\d{3,4}$/.test(value) || Number(value) < 1024 || Number(value) > 65535) throw new Error('Invalid STUDYC_LOCAL_PORT');
  return Number(value);
}
export default defineConfig({plugins:[react()], server:{proxy: localProxy, strictPort:true,
  // Local runtime credentials and teacher content are never static assets.
  fs:{deny:['.env','.env.*','*.{crt,pem}','**/.git/**','**/.local/**','**/server/**']},
}, preview:{proxy, strictPort:true}});
