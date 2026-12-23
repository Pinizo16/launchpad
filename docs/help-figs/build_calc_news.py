import sys,re
sys.path.insert(0,'.')
import figs2
from figs import fig
D='../docs/launchpad-main/docs/help/'
# ---------- Calculadora ----------
s=open(D+'calculator.html').read()
a=s.index('<h1 data-i18n-es>')
head=s[:a]
tail='''  </div>
  <script src="_base.js"></script>
</body>
</html>
'''
ES=f'''<h1 data-i18n-es>Calculadora</h1>
    <h1 data-i18n-en>Calculator</h1>
    <div data-i18n-es>

<p class="lead">La <strong>Calculadora</strong> evalúa expresiones completas (no solo operación a operación), con modo básico y científico, memoria, historial y vista previa del resultado mientras escribes. Viene <strong>desactivada</strong>: actívala en Ajustes → Pestañas de la barra lateral. Todo se calcula en tu navegador, sin <code>eval</code>.</p>
<nav class="toc" aria-label="Índice"><a href="#vista">Vista general</a><a href="#uso">Escribir y calcular</a><a href="#operaciones">Operaciones y porcentajes</a><a href="#funciones">Funciones y constantes</a><a href="#angulos">Grados y radianes</a><a href="#memoria">Memoria y ANS</a><a href="#historial">Historial</a><a href="#errores">Mensajes de error</a><a href="#faq">Preguntas frecuentes</a></nav>

<h2 id="vista">Vista general</h2>
{fig('calc','es','Calculadora en modo Científica con una expresión en curso. El número grande es el resultado en vivo; al pulsar Intro o «=» pasa al historial.')}
<ol class="steps">
  <li><strong>Modo y unidad.</strong> <em>Básica</em> muestra solo el teclado numérico; <em>Científica</em> añade las teclas de funciones y la memoria. <em>DEG / RAD</em> elige grados o radianes.</li>
  <li><strong>Pantalla.</strong> Escribes la expresión arriba; el resultado aparece debajo mientras la expresión sea algo más que un número.</li>
  <li><strong>2nd.</strong> Cambia las teclas a su función inversa: sin → sin⁻¹, cos → cos⁻¹, tan → tan⁻¹, ln → eˣ, log → 10ˣ, √ → x², ∛ → x³.</li>
  <li><strong>Memoria.</strong> MC, MR, M+ y M−, más los paréntesis. Una «M» junto al selector indica que hay un valor guardado.</li>
  <li><strong>Teclado numérico.</strong> Con <kbd>C</kbd> (borrar todo), <kbd>⌫</kbd>, <kbd>%</kbd>, <kbd>±</kbd> y <kbd>=</kbd>.</li>
  <li><strong>Historial.</strong> Las últimas 30 operaciones, con botones para reutilizarlas.</li>
</ol>

<h2 id="uso">Escribir y calcular</h2>
<ul>
  <li>Escribe con el teclado físico o pulsa las teclas. <kbd>Intro</kbd> calcula; <kbd>Esc</kbd> borra todo.</li>
  <li>Puedes <strong>pegar</strong> texto (botón Pegar o <kbd>Ctrl</kbd>+<kbd>V</kbd>): solo se conservan los caracteres que el motor entiende. Los botones junto al resultado lo <strong>copian</strong> al portapapeles.</li>
  <li>Al calcular, el resultado queda en pantalla; si a continuación pulsas un operador (<code>+</code>, <code>×</code>…) sigue con ese valor, y si pulsas un número empiezas una expresión nueva.</li>
  <li>Admite coma o punto decimal. Como separador de argumentos en funciones usa <code>;</code> o <code>,</code>: <code>nroot(27; 3)</code>. El resultado se muestra con coma en español y con punto en inglés.</li>
  <li>Los operadores <code>×</code>, <code>÷</code> y <code>−</code> equivalen a <code>*</code>, <code>/</code> y <code>-</code>. Las mayúsculas dan igual.</li>
  <li>Si dejas un operador al final o paréntesis sin cerrar, la vista previa los completa; se muestra el resultado igualmente.</li>
  <li>Longitud máxima de la expresión: <strong>300 caracteres</strong>. El resultado tiene 12 cifras significativas y pasa a notación científica por encima de 10¹⁵ o por debajo de 10⁻⁹.</li>
</ul>

<h2 id="operaciones">Operaciones y porcentajes</h2>
<div class="tbl-wrap"><table>
  <thead><tr><th>Operación</th><th>Cómo se escribe</th><th>Notas</th></tr></thead>
  <tbody>
    <tr><td>Suma, resta, producto, división</td><td><code>+</code> <code>-</code> <code>*</code> <code>/</code></td><td>Dividir entre 0 da error.</td></tr>
    <tr><td>Potencia</td><td><code>2^10</code></td><td>Asociativa por la derecha: <code>2^3^2</code> = 2⁹. Una base negativa con exponente decimal da error.</td></tr>
    <tr><td>Paréntesis</td><td><code>(1+2)*3</code></td><td>Hasta 200 niveles de anidación.</td></tr>
    <tr><td>Multiplicación implícita</td><td><code>2π</code>, <code>2(3+1)</code>, <code>3sin(30)</code></td><td>No hace falta escribir <code>*</code>.</td></tr>
    <tr><td>Factorial</td><td><code>5!</code></td><td>Solo enteros de 0 a 170.</td></tr>
    <tr><td>Porcentaje</td><td><code>50%</code>, <code>200+10%</code></td><td>Solo con <code>+</code> o <code>−</code> es relativo al primer operando: <code>200+10%</code> = 220 y <code>200−10%</code> = 180. En cualquier otro caso, <code>50%</code> vale 0,5.</td></tr>
    <tr><td>Inverso</td><td>tecla <code>1/x</code></td><td>Inserta <code>^(−1)</code>.</td></tr>
    <tr><td>Cambiar signo</td><td>tecla <code>±</code></td><td>Cambia el signo del último número.</td></tr>
  </tbody>
</table></div>

<h2 id="funciones">Funciones y constantes</h2>
<div class="tbl-wrap"><table>
  <thead><tr><th>Grupo</th><th>Funciones</th></tr></thead>
  <tbody>
    <tr><td>Trigonometría</td><td><code>sin</code> <code>cos</code> <code>tan</code> <code>asin</code> <code>acos</code> <code>atan</code> (también <code>sen</code>, <code>asen</code>, <code>arcsin</code>, <code>arccos</code>, <code>arctan</code>)</td></tr>
    <tr><td>Hiperbólicas</td><td><code>sinh</code> <code>cosh</code> <code>tanh</code></td></tr>
    <tr><td>Logaritmos y exponencial</td><td><code>ln</code> (natural), <code>log</code> (base 10), <code>log2</code> (base 2), <code>exp</code> (eˣ). Con argumento ≤ 0 dan error de dominio.</td></tr>
    <tr><td>Raíces</td><td><code>sqrt</code> (también <code>raiz</code>), <code>cbrt</code>, <code>nroot(x; n)</code>. Con <code>sqrt</code> de un número negativo hay error; <code>cbrt</code> admite negativos.</td></tr>
    <tr><td>Valor absoluto</td><td><code>abs</code></td></tr>
    <tr><td>Constantes</td><td><code>π</code> o <code>pi</code> (3,14159…), <code>e</code> (2,71828…), <code>ans</code> (último resultado)</td></tr>
  </tbody>
</table></div>
<p>Ejemplos: <code>sqrt(2)</code> → 1,4142; <code>sin(90)</code> → 1 (en grados); <code>nroot(27; 3)</code> → 3; <code>log(100)</code> → 2; <code>5!</code> → 120; <code>ans*2</code> → el doble del último resultado.</p>

<h2 id="angulos">Grados y radianes</h2>
<ul>
  <li>La unidad por defecto es <strong>DEG (grados)</strong>. Cambia a RAD con el selector; la elección se guarda en tu cuenta.</li>
  <li>En grados, los múltiplos de 90° son exactos: <code>sin(180)</code> da 0 y <code>cos(90)</code> da 0, sin restos como 1,2e-16. <code>tan(90)</code> da error de dominio.</li>
  <li>Las inversas (<code>asin</code>, <code>acos</code>, <code>atan</code>) devuelven el resultado en la unidad elegida. <code>asin</code> y <code>acos</code> solo aceptan valores entre −1 y 1.</li>
  <li>Cada entrada del historial con trigonometría lleva una etiqueta DEG o RAD. Al reutilizarla, el selector vuelve a esa unidad.</li>
</ul>

<h2 id="memoria">Memoria y ANS</h2>
<ul>
  <li><strong>M+</strong> y <strong>M−</strong> suman o restan a la memoria el resultado en pantalla (o el de la vista previa). Si no hay ningún valor aviso «No hay un valor que guardar en la memoria».</li>
  <li><strong>MR</strong> inserta el valor de la memoria en la expresión (entre paréntesis si es negativo); <strong>MC</strong> la pone a 0. MR y MC están desactivados mientras la memoria vale 0.</li>
  <li><strong>ANS</strong> (tecla o escribir <code>ans</code>) es el resultado de la última operación del historial; vale 0 si no hay ninguna.</li>
  <li>La memoria persiste: se guarda con tu cuenta, igual que el modo, la unidad y el historial.</li>
</ul>

<h2 id="historial">Historial</h2>
<ul>
  <li>Guarda las <strong>30</strong> últimas operaciones, la más reciente primero. No guarda dos veces seguidas la misma.</li>
  <li>Pulsa la <strong>expresión</strong> para volver a cargarla y editarla; pulsa el <strong>valor</strong> para insertarlo en la expresión actual.</li>
  <li>El icono de la papelera <em>Borrar historial</em> lo vacía.</li>
</ul>

<h2 id="errores">Mensajes de error</h2>
<div class="tbl-wrap"><table>
  <thead><tr><th>Mensaje</th><th>Causa habitual</th></tr></thead>
  <tbody>
    <tr><td>Expresión no válida</td><td>Paréntesis sin pareja, función desconocida, número de argumentos incorrecto o caracteres que no son matemáticos.</td></tr>
    <tr><td>No se puede dividir entre 0</td><td><code>1/0</code>, o <code>0^(−1)</code>.</td></tr>
    <tr><td>Fuera del dominio de la función</td><td><code>sqrt(−1)</code>, <code>ln(0)</code>, <code>asin(2)</code>, <code>(−8)^0,5</code>, <code>2,5!</code>.</td></tr>
    <tr><td>Resultado demasiado grande</td><td><code>171!</code>, <code>10^400</code>.</td></tr>
    <tr><td>Expresión demasiado larga</td><td>Más de 300 caracteres o demasiados niveles de anidación.</td></tr>
  </tbody>
</table></div>

<h2 id="faq">Preguntas frecuentes</h2>
<div class="faq">
<details><summary>No veo la pestaña Calculadora</summary><p>Está desactivada por defecto. Actívala en Ajustes → Pestañas de la barra lateral.</p></details>
<details><summary>¿Por qué <code>0,1+0,2</code> da 0,3?</summary><p>El motor redondea a 12 cifras significativas para evitar artefactos binarios (0,30000000000000004).</p></details>
<details><summary>¿Por qué <code>sin(180)</code> no da 1,2e-16?</summary><p>En grados los múltiplos de 90° se calculan de forma exacta.</p></details>
<details><summary>¿Se sincroniza entre dispositivos?</summary><p>Sí: modo, unidad angular, memoria e historial se guardan en tu cuenta del servidor.</p></details>
</div>

    </div>
    <div data-i18n-en>
'''
EN=f'''<p class="lead">The <strong>Calculator</strong> evaluates whole expressions (not just one operation at a time), with basic and scientific modes, memory, history and a live preview of the result as you type. It is <strong>off</strong> by default: turn it on in Settings → Sidebar tabs. Everything is computed in your browser, without <code>eval</code>.</p>
<nav class="toc" aria-label="Index"><a href="#vista">Overview</a><a href="#uso">Typing and calculating</a><a href="#operaciones">Operations and percentages</a><a href="#funciones">Functions and constants</a><a href="#angulos">Degrees and radians</a><a href="#memoria">Memory and ANS</a><a href="#historial">History</a><a href="#errores">Error messages</a><a href="#faq">FAQ</a></nav>

<h2 id="vista">Overview</h2>
{fig('calc','en','Calculator in Scientific mode with an expression in progress. The large number is the live result; pressing Enter or “=” sends it to the history.')}
<ol class="steps">
  <li><strong>Mode and unit.</strong> <em>Basic</em> shows only the keypad; <em>Scientific</em> adds the function keys and memory. <em>DEG / RAD</em> selects degrees or radians.</li>
  <li><strong>Display.</strong> You type the expression on top; the result appears below as long as the expression is more than a plain number.</li>
  <li><strong>2nd.</strong> Switches keys to their inverse: sin → sin⁻¹, cos → cos⁻¹, tan → tan⁻¹, ln → eˣ, log → 10ˣ, √ → x², ∛ → x³.</li>
  <li><strong>Memory.</strong> MC, MR, M+ and M−, plus parentheses. An “M” next to the selector shows a stored value.</li>
  <li><strong>Keypad.</strong> With <kbd>C</kbd> (clear all), <kbd>⌫</kbd>, <kbd>%</kbd>, <kbd>±</kbd> and <kbd>=</kbd>.</li>
  <li><strong>History.</strong> The last 30 operations, with buttons to reuse them.</li>
</ol>

<h2 id="uso">Typing and calculating</h2>
<ul>
  <li>Type with the physical keyboard or tap the keys. <kbd>Enter</kbd> calculates; <kbd>Esc</kbd> clears everything.</li>
  <li>You can <strong>paste</strong> text (Paste button or <kbd>Ctrl</kbd>+<kbd>V</kbd>): only characters the engine understands are kept. The buttons next to the result <strong>copy</strong> it to the clipboard.</li>
  <li>After calculating, the result stays on screen; pressing an operator (<code>+</code>, <code>×</code>…) continues from that value, and pressing a number starts a new expression.</li>
  <li>Decimal point or comma are accepted. As an argument separator in functions use <code>;</code> or <code>,</code>: <code>nroot(27; 3)</code>. Results are shown with a comma in Spanish and a point in English.</li>
  <li><code>×</code>, <code>÷</code> and <code>−</code> are equivalent to <code>*</code>, <code>/</code> and <code>-</code>. Case does not matter.</li>
  <li>If you leave a trailing operator or unclosed parentheses, the preview completes them and the result is still shown.</li>
  <li>Maximum expression length: <strong>300 characters</strong>. Results have 12 significant digits and switch to scientific notation above 10¹⁵ or below 10⁻⁹.</li>
</ul>

<h2 id="operaciones">Operations and percentages</h2>
<div class="tbl-wrap"><table>
  <thead><tr><th>Operation</th><th>How to write it</th><th>Notes</th></tr></thead>
  <tbody>
    <tr><td>Add, subtract, multiply, divide</td><td><code>+</code> <code>-</code> <code>*</code> <code>/</code></td><td>Dividing by 0 is an error.</td></tr>
    <tr><td>Power</td><td><code>2^10</code></td><td>Right-associative: <code>2^3^2</code> = 2⁹. A negative base with a fractional exponent is an error.</td></tr>
    <tr><td>Parentheses</td><td><code>(1+2)*3</code></td><td>Up to 200 nesting levels.</td></tr>
    <tr><td>Implicit multiplication</td><td><code>2π</code>, <code>2(3+1)</code>, <code>3sin(30)</code></td><td>No need to type <code>*</code>.</td></tr>
    <tr><td>Factorial</td><td><code>5!</code></td><td>Integers from 0 to 170 only.</td></tr>
    <tr><td>Percent</td><td><code>50%</code>, <code>200+10%</code></td><td>Only with <code>+</code> or <code>−</code> it is relative to the first operand: <code>200+10%</code> = 220 and <code>200−10%</code> = 180. Otherwise <code>50%</code> is 0.5.</td></tr>
    <tr><td>Reciprocal</td><td><code>1/x</code> key</td><td>Inserts <code>^(−1)</code>.</td></tr>
    <tr><td>Toggle sign</td><td><code>±</code> key</td><td>Changes the sign of the last number.</td></tr>
  </tbody>
</table></div>

<h2 id="funciones">Functions and constants</h2>
<div class="tbl-wrap"><table>
  <thead><tr><th>Group</th><th>Functions</th></tr></thead>
  <tbody>
    <tr><td>Trigonometry</td><td><code>sin</code> <code>cos</code> <code>tan</code> <code>asin</code> <code>acos</code> <code>atan</code> (also <code>sen</code>, <code>asen</code>, <code>arcsin</code>, <code>arccos</code>, <code>arctan</code>)</td></tr>
    <tr><td>Hyperbolic</td><td><code>sinh</code> <code>cosh</code> <code>tanh</code></td></tr>
    <tr><td>Logarithms and exponential</td><td><code>ln</code> (natural), <code>log</code> (base 10), <code>log2</code> (base 2), <code>exp</code> (eˣ). An argument ≤ 0 gives a domain error.</td></tr>
    <tr><td>Roots</td><td><code>sqrt</code> (also <code>raiz</code>), <code>cbrt</code>, <code>nroot(x; n)</code>. <code>sqrt</code> of a negative number is an error; <code>cbrt</code> accepts negatives.</td></tr>
    <tr><td>Absolute value</td><td><code>abs</code></td></tr>
    <tr><td>Constants</td><td><code>π</code> or <code>pi</code> (3.14159…), <code>e</code> (2.71828…), <code>ans</code> (last result)</td></tr>
  </tbody>
</table></div>
<p>Examples: <code>sqrt(2)</code> → 1.4142; <code>sin(90)</code> → 1 (in degrees); <code>nroot(27; 3)</code> → 3; <code>log(100)</code> → 2; <code>5!</code> → 120; <code>ans*2</code> → twice the last result.</p>

<h2 id="angulos">Degrees and radians</h2>
<ul>
  <li>The default unit is <strong>DEG (degrees)</strong>. Switch to RAD with the selector; your choice is saved to your account.</li>
  <li>In degrees, multiples of 90° are exact: <code>sin(180)</code> gives 0 and <code>cos(90)</code> gives 0, without leftovers like 1.2e-16. <code>tan(90)</code> is a domain error.</li>
  <li>Inverse functions (<code>asin</code>, <code>acos</code>, <code>atan</code>) return the result in the selected unit. <code>asin</code> and <code>acos</code> only accept values between −1 and 1.</li>
  <li>Every history entry with trigonometry carries a DEG or RAD tag. Reusing it switches the selector back to that unit.</li>
</ul>

<h2 id="memoria">Memory and ANS</h2>
<ul>
  <li><strong>M+</strong> and <strong>M−</strong> add or subtract the on-screen result (or the preview) to memory. With no value you get “There is no value to store in memory”.</li>
  <li><strong>MR</strong> inserts the memory value into the expression (in parentheses if negative); <strong>MC</strong> sets it to 0. MR and MC are disabled while memory is 0.</li>
  <li><strong>ANS</strong> (the key, or type <code>ans</code>) is the result of the last operation in the history; it is 0 if there is none.</li>
  <li>Memory persists: it is saved with your account, like the mode, unit and history.</li>
</ul>

<h2 id="historial">History</h2>
<ul>
  <li>Keeps the last <strong>30</strong> operations, newest first. The same operation is not stored twice in a row.</li>
  <li>Click the <strong>expression</strong> to load it again and edit it; click the <strong>value</strong> to insert it into the current expression.</li>
  <li>The <em>Clear history</em> trash icon empties it.</li>
</ul>

<h2 id="errores">Error messages</h2>
<div class="tbl-wrap"><table>
  <thead><tr><th>Message</th><th>Usual cause</th></tr></thead>
  <tbody>
    <tr><td>Invalid expression</td><td>Unmatched parenthesis, unknown function, wrong number of arguments or non-math characters.</td></tr>
    <tr><td>Cannot divide by 0</td><td><code>1/0</code>, or <code>0^(−1)</code>.</td></tr>
    <tr><td>Outside the function domain</td><td><code>sqrt(−1)</code>, <code>ln(0)</code>, <code>asin(2)</code>, <code>(−8)^0.5</code>, <code>2.5!</code>.</td></tr>
    <tr><td>Result too large</td><td><code>171!</code>, <code>10^400</code>.</td></tr>
    <tr><td>Expression too long</td><td>More than 300 characters or too many nesting levels.</td></tr>
  </tbody>
</table></div>

<h2 id="faq">FAQ</h2>
<div class="faq">
<details><summary>I cannot see the Calculator tab</summary><p>It is off by default. Turn it on in Settings → Sidebar tabs.</p></details>
<details><summary>Why does <code>0.1+0.2</code> give 0.3?</summary><p>The engine rounds to 12 significant digits to avoid binary artifacts (0.30000000000000004).</p></details>
<details><summary>Why does <code>sin(180)</code> not give 1.2e-16?</summary><p>In degrees, multiples of 90° are computed exactly.</p></details>
<details><summary>Does it sync across devices?</summary><p>Yes: mode, angle unit, memory and history are stored in your server account.</p></details>
</div>

'''
open(D+'calculator.html','w').write(head+ES+EN+tail)

# ---------- Noticias: figura ----------
n=open(D+'news.html').read()
add={'es':f'''<h2 id="vista">Vista general</h2>
      {fig('news','es','Barra de noticias de Inicio: (1) el menú ⋮ de cada noticia; (2) el engranaje abre la configuración.')}
      <h2>Barra de Inicio y pestaña</h2>''','en':f'''<h2 id="vista">Overview</h2>
      {fig('news','en','Home news bar: (1) the ⋮ menu of each story; (2) the gear opens the settings.')}
      <h2>Home bar and tab</h2>'''}
n=n.replace('<h2>Barra de Inicio y pestaña</h2>',add['es']).replace('<h2>Home bar and tab</h2>',add['en'])
open(D+'news.html','w').write(n)
