import { defineConfig } from 'vite'
import solid from 'vite-plugin-solid'
import path from 'node:path'
export default defineConfig({
	plugins: [solid()],
	resolve: { alias: { '@': path.resolve(__dirname, './src') } },
	worker: { format: 'es' },
	build: {
		target: 'es2022',
		sourcemap: false,
		rollupOptions: { input: path.resolve(__dirname, 'index.html') },
	},
})
