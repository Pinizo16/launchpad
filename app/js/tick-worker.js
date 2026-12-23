/* Launchpad — reloj de apoyo para alarmas.
 * Los temporizadores de una pestaña en segundo plano se ralentizan (hasta 1 vez por minuto) o se
 * congelan; los de un Worker dedicado no sufren esa limitación. Solo emite un latido por segundo:
 * toda la lógica (qué alarma toca, evitar duplicados, sonido) sigue en tools.js. */
'use strict';
setInterval(function () { self.postMessage(Date.now()); }, 1000);
