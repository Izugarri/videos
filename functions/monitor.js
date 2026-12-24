export async function onRequest(context) {
  // Añade aquí las URLs exactas donde está el texto "Monitor control"
  const origenes = [
    "https://videos.videomusica.es/pagefind/Control",
    "https://www.simplyred.es/pagefind/Control",
    "https://www.steviewonder.es/pagefind/Control"
  ];

  const textoEsperado = "Monitor control";

  const resultados = await Promise.all(
    origenes.map(async (url) => {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 8000);

        const respuesta = await fetch(url, {
          method: "GET",
          signal: controller.signal,
          headers: {
            "User-Agent": "Monitor-Cloudflare-Pages",
            "Cache-Control": "no-cache" // Evita leer versiones cacheadas
          }
        });
        clearTimeout(timeout);

        const contenido = await respuesta.text();
        const tieneTexto = contenido.includes(textoEsperado);
        const todoCorrecto = respuesta.ok && tieneTexto;

        return {
          url,
          ok: todoCorrecto,
          status: respuesta.status,
          textoEncontrado: tieneTexto
        };
      } catch (error) {
        return {
          url,
          ok: false,
          status: error.message,
          textoEncontrado: false
        };
      }
    })
  );

  const fallos = resultados.filter((r) => !r.ok);

  if (fallos.length > 0) {
    return new Response(
      JSON.stringify({ estado: "CAIDO", fallos, detalle: resultados }, null, 2),
      {
        status: 503, // Uptime Doctor detectará este código como caída
        headers: {
          "Content-Type": "application/json;charset=UTF-8",
          "Cache-Control": "no-store"
        }
      }
    );
  }

  return new Response(
    JSON.stringify({ estado: "OK", detalle: resultados }, null, 2),
    {
      status: 200, // Todo correcto
      headers: {
        "Content-Type": "application/json;charset=UTF-8",
        "Cache-Control": "no-store"
      }
    }
  );
}
