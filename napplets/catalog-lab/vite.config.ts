import {defineConfig, loadEnv} from 'vite';
import {nip5aManifest} from '@napplet/vite-plugin';

export default defineConfig(({mode}) => {
  if (loadEnv(mode, '.', 'VITE_DEV_PRIVKEY_HEX').VITE_DEV_PRIVKEY_HEX) throw Error('Catalog Lab builds must be unsigned.');
  return {plugins:[nip5aManifest({nappletType:'catalog-lab', title:'Catalog Lab', artifactMode:'single-file',
    description:'Inspect verified named napplets and choose an intent handler.', requires:{infer:false, explicit:['catalog','intent']}})],
    build:{outDir:'dist', target:'es2022', sourcemap:false, modulePreload:false}};
});
