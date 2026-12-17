// Teste sem Discord: npm run check
import { coletar } from './monitor.js';

const todos = await coletar();
const porFonte = Object.groupBy(todos, (a) => a.fonte);
for (const [fonte, lista] of Object.entries(porFonte)) {
  console.log(`\n## ${fonte} (${lista!.length})`);
  for (const a of lista!.slice(0, 5)) console.log(`- ${a.titulo}\n  ${a.url}`);
}
