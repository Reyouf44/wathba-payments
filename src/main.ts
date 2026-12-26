import 'reflect-metadata';
import { createApp } from './app';

async function main(): Promise<void> {
  const app = await createApp();
  await app.listen(Number(process.env.PORT ?? 8080), '0.0.0.0');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
