import type { Messages } from './en';

// written for the searches in Spanish (sintetizador wavetable online gratis, sintetizador en el navegador), not
// translated word for word; the knobs and sections keep the names of the synth
export const es: Messages = {
  meta: {
    title: 'Chisper: sintetizador wavetable online gratis',
    description:
      'Sintetizador online gratis en el navegador: dos osciladores wavetable con unísono de 8 voces, ruido, filtro, envolventes, LFO, efectos, piano roll y MIDI. Sin instalar.',
    ogImageAlt: 'Chisper, un sintetizador wavetable gratis',
  },
  openSynth: 'Abrir el sintetizador',
  hero: {
    h1: 'Chisper: sintetizador wavetable gratis',
    lead: 'Chisper es un **sintetizador wavetable gratis** (de tablas de ondas) que funciona en el navegador, en el ordenador, un Chromebook o el móvil: **sin descargas ni cuenta**.',
    details:
      '**Dos osciladores** con **unísono supersaw** de hasta 8 voces, un **oscilador de ruido**, un filtro en cada voz, tres envolventes y cuatro LFO que arrastras a **cualquier control**, distorsión, un filtro como efecto, chorus, delay, compresor, reverb y EQ. Conecta un teclado MIDI o toca con el teclado del ordenador, y graba lo que tocas en el **piano roll**.',
    listen: 'Escúchalo',
    screenshotAlt:
      'El sintetizador Chisper tocando acordes: se mueven las ondas de los dos osciladores, los puntos de las envolventes y del LFO, el filtro y el espectro',
  },
  listen: {
    h2: 'Presets de sintetizador gratis: escúchalos',
    lead: 'Todos estos sonidos son presets gratis del sintetizador wavetable Chisper, grabados directamente de su salida: bajos, leads, plucks, teclados y FX. Abre cualquiera con un clic, tócalo con tu teclado, mueve sus controles y guarda tu propia versión, sin registrarte.',
  },
  synthesis: {
    h2: '¿Qué es un sintetizador wavetable?',
    table: {
      h3: 'Cómo funciona la síntesis wavetable',
      text: 'Un sintetizador wavetable toca una tabla de ondas de un solo ciclo (frames) en lugar de una onda fija. Al recorrer la tabla, el timbre cambia mientras suena la nota: de una onda sinusoidal suave a una sierra brillante, un formante vocal o un gruñido metálico. Es el sonido de muchos bajos, leads y pads actuales.',
      alt: 'Una wavetable: sus frames apilados de una onda sinusoidal (frame 1) a una sierra (frame 256), el control Wave en el frame que suena',
    },
    styles: {
      h3: 'Cualquier estilo de música electrónica',
      text: 'Con Chisper puedes hacer música de cualquier estilo electrónico y más allá, de temas de club a bandas sonoras de cine y videojuegos. Sus bajos, leads, pads, plucks, teclados y efectos encajan en cualquier producción con sintetizadores.',
      genres: [
        'House',
        'Techno',
        'Trance',
        'Drum and bass',
        'Dubstep',
        'Synthwave',
        'Lo-fi hip hop',
        'Ambient',
        'Trap',
        'Pop',
        'Hip hop',
        'EDM',
      ],
    },
    online: {
      h3: 'Gratis y online, sin instalar nada',
      text: 'Chisper es un sintetizador wavetable online y gratis: la misma síntesis que los sintetizadores wavetable de escritorio, sin instalar nada. Ábrelo, elige una tabla y gira el control Wave para oír cómo cambian los frames.',
    },
  },
  features: {
    wavetables: {
      h2: 'Osciladores wavetable con tablas de 256 frames',
      text: [
        'Haz que el sonido cambie mientras suena: el control Wave recorre una wavetable y el timbre cambia con él. Dos osciladores tocan tablas de hasta 256 frames de una biblioteca ordenada en carpetas, y cada cambio de frame entra con un fundido suave. Las tablas con marca de morph se expanden a 256 frames.',
        'Cada oscilador tiene Oct, Semi y Fine, y Phase y Phase rand fijan dónde empiezan sus voces.',
      ],
      more: 'Wavetables: importar, crear desde audio, dibujar',
    },
    unison: {
      h2: 'Unísono supersaw: hasta 8 voces',
      text: [
        'El supersaw ancho y denso de los leads de trance y EDM. Hasta 8 voces por oscilador: Detune las separa en afinación, Blend equilibra las voces centrales y las laterales (75 % por defecto) y las laterales se alternan a izquierda y derecha para un sonido estéreo amplio.',
      ],
    },
    noise: {
      h2: 'Oscilador de ruido: ruido blanco, rosa y marrón, 90 samples',
      text: [
        'Añade lo que una onda afinada no puede: **el siseo de un riser**, **el golpe de una batería**, **el aire de un pad**. El oscilador de ruido suena en cada voz junto a los dos osciladores wavetable y pasa por el mismo filtro y por ENV 1.',
        'Elige entre 90 samples: ruido blanco, rosa y marrón, hi-hats, palmas, campanas, crepitar de vinilo, siseo de cinta y viento. Tócalo en Loop o en One-shot; con Pitch Track sigue las teclas.',
      ],
      uses: {
        h3: 'Lo que puedes crear con ruido',
        items: [
          { term: 'Risers y barridos', text: 'ruido blanco que crece y se abre hasta el drop.' },
          {
            term: 'Golpes de batería',
            text: 'el chasquido de un hi-hat o una palma da pegada a un bajo o un pluck.',
          },
          {
            term: 'Textura lo-fi',
            text: 'crepitar de vinilo y siseo de cinta para la calidez del lo-fi hip hop.',
          },
          { term: 'Aire', text: 'un toque de ruido rosa hace respirar pads y leads.' },
        ],
      },
      figureAlt:
        'Los colores del ruido: el espectro del ruido blanco (plano), rosa (−3 dB por octava), marrón (−6 dB por octava), azul (+3 dB) y violeta (+6 dB) de 20 Hz a 20 kHz',
    },
    filter: {
      h2: 'Un filtro en cada voz: 30 tipos',
      text: [
        'Cada nota tiene su propio filtro, así que una envolvente lo abre en cada nota de un acorde por separado, como en los sintetizadores polifónicos analógicos. Una escalera cálida de 6 a 24 dB que conserva los graves al subir la resonancia, paso bajo y paso alto de 6 a 24 dB, paso banda, pico y notch, estantes y campanas de ecualizador, y los tipos clásicos: con Cutoff, Res, Drive hacia el filtro y Comp, que devuelve el cuerpo que se lleva la resonancia.',
      ],
    },
    modulation: {
      h2: 'Modulación arrastrando: envolventes, LFO y velocidad',
      text: [
        'Haz que cualquier control se mueva: arrastra la pestaña de una fuente hasta él, en modo unipolar o bipolar, con hasta 64 rutas, 4 por control. Las fuentes: tres envolventes (ENV 1 es el volumen) con una curva ajustable en cada etapa, cuatro LFO con cinco formas, formas propias dibujadas con puntos y patrones listos de Sidechain, Rhythm y Steps, y la velocidad de cada nota (VELO).',
        'Los LFO, los tiempos de las envolventes y el delay se sincronizan con el tempo, con tresillos y puntillos, o siguen un MIDI Clock.',
      ],
      more: 'Modulación: envolventes, LFO, velocidad',
    },
    effects: {
      h2: 'Efectos: distorsión, filtro, chorus, delay, compresor, reverb y EQ',
      text: [
        'Termina el sonido dentro del sintetizador: distorsión (soft clip, hard clip o tube, con sobremuestreo), un filtro sobre todo el sonido (los tipos del filtro de una voz, con Drive y un Pan que separa los cortes del canal izquierdo y del derecho: barridos con un LFO o un macro), un chorus (cuatro voces que mueve un LFO, que puede seguir el tempo: la anchura de pads y supersaws), un delay (normal o ping-pong, con un filtro de banda en la realimentación y un desfase estéreo Haas), un compresor (de una banda, o de tres bandas que se aprietan y se levantan: el sonido denso de los bajos modernos), una reverb algorítmica de 16 líneas y un EQ de dos bandas (un estante, una campana o un paso alto o bajo cada una: los graves limpios, los medios recortados, aire arriba). Arrástralos en cualquier orden; cada uno tiene su Mix y sus presets. Un limitador en el máster evita que la salida sature, o en su lugar un soft clip que responde antes y redondea los picos fuertes.',
      ],
      more: 'Efectos: reverb, delay, chorus, compresor, EQ',
    },
    playing: {
      h2: 'Toca con MIDI, el teclado del ordenador o la pantalla táctil',
      text: [
        'Tócalo como un instrumento: con un teclado MIDI (velocidad y pitch bend), con el teclado del ordenador (con cambio de octava) o con el piano en pantalla y su rueda de pitch, también en una pantalla táctil. Hasta 12 notas en Poly, o mono, con legato y portamento.',
      ],
      more: 'Teclado MIDI, Chromebook e iPad: configuración y soluciones',
    },
    track: {
      h2: 'Piano roll online: graba, edita e importa MIDI',
      text: [
        'Convierte lo que tocas en un loop: **graba** desde un teclado MIDI, el teclado del ordenador o el piano en pantalla, **dibuja notas** en el piano roll o **arrastra un archivo MIDI**. El clip, un loop de hasta 32 compases, suena a su tempo a través del sintetizador.',
        'Cuantiza a una rejilla de 1/4 a 1/64 con tresillos, ajusta la velocidad, copia, duplica y deshaz. Exporta el clip como .mid para tu DAW, o guárdalo sin registrarte y compártelo con un enlace; un preset puede abrirse con su clip.',
      ],
      figureAlt:
        'El piano roll de Chisper: un loop de cuatro compases con acordes y una melodía sobre dos octavas de teclas, la velocidad de cada nota debajo y el cursor de reproducción en el tercer compás',
    },
    editor: {
      h2: 'Editor de wavetables: dibuja o importa tablas',
      text: [
        'Crea tus propias wavetables: dibuja un frame a mano, convierte cualquier archivo de audio en una tabla o carga las wavetables WAV que ya tienes de otros sintetizadores y packs de wavetables (se lee su marca clm).',
      ],
      screenshotAlt: 'El editor de wavetables de Chisper: los frames de una tabla y el que se está dibujando',
      more: 'Editor de wavetables: dibujar, importar WAV, crear desde audio',
    },
    presets: {
      h2: 'Presets gratis de la comunidad, por enlace',
      text: [
        'Guarda un sonido sin registrarte y compártelo con un enlace: quien lo abra oirá el mismo sonido. Explora los presets de otros en Popular o búscalos por nombre, y edita los tuyos más tarde desde el mismo navegador.',
      ],
      cta: 'Ver los presets',
    },
  },
  figures: {
    wavetables:
      'Los dos osciladores de Chisper: el Osc 1 en el frame 33 de la wavetable Gyroscope, el Osc 2 una octava abajo en el frame 17 de Orbit, cada uno con Gain, Pan, Wave, Warp, Detune y Blend',
    unison:
      'Detune pulsado en el Osc 1: las 8 voces de su unísono sobre una onda de sierra, las centrales en verde',
    filter:
      'El filtro de Chisper: la respuesta de un lowpass resonante, con sus controles Cutoff, Res y Gain',
    modulation:
      'El Osc 2 de Chisper en la wavetable Sub Sine sobre ENV 1 y LFO 1: la forma Kick del LFO 1 mueve el Gain del Osc 2 y ENV 2 mueve el Rate del LFO 1',
    effects:
      'Los efectos de Chisper: distorsión soft clip, un delay ping-pong con su filtro de banda y la reverb',
    playing:
      'Chisper en un móvil: el sintetizador sobre dos filas de teclas, las teclas de octava y la rueda de pitch',
  },
  finale: {
    h2: 'Toca ahora el sintetizador online gratis',
    text: 'Sin descargas ni cuenta: abre Chisper y toca con el teclado del ordenador, un teclado MIDI o las teclas en pantalla.',
  },
  card: {
    categories: { bass: 'Bajo', lead: 'Lead', pluck: 'Pluck', keys: 'Teclados', pad: 'Pad', fx: 'FX' },
    open: 'Abrir en Chisper',
    play: 'Reproducir {name}',
    seek: 'Posición en {name}',
  },
  demos: {
    'biting-brass-keys':
      'Dos unísonos de 8 voces de una tabla de sierra Moog a una octava; el LFO 1 mueve las dos posiciones de wavetable, la ENV 2 abre el filtro y la distorsión.',
    'rhodes-keys':
      'Una tabla de Rhodes en unísono de 2 voces sobre una tabla de vibráfono; ENV 2 en el cutoff y un LFO lento en las ganancias: trémolo.',
    'lo-fi-tape-keys':
      'Una tabla de Wurlitzer con distorsión suave; dos LFO hacen oscilar un delay corto: el flutter de cinta del lo-fi hip hop.',
    'ufo-drone':
      'Las envolventes barren la posición de wavetable por dos tablas y el pitch bend baja un tono y vuelve: un drone ambient de ciencia ficción.',
    'harp-pluck':
      'Tablas de instrumentos reales: un arpa y una guitarra de nailon una octava más arriba, cada una con su propio decay.',
    'noise-riser':
      'Unísono de 8 + 4 voces para los build-ups del EDM; la ENV 3 abre el detune a medida que crece el riser y el pitch bend lo sube dos semitonos al final.',
    'wind-storm':
      'Solo el oscilador de ruido: ruido blanco en cuatro notas que crecen por un paso bajo resonante; una forma de LFO dibujada sopla ráfagas en el cutoff y en el Gain del ruido.',
    'acid-bass':
      'Un bajo acid mono: una tabla one-shot percusiva y una sierra analógica desafinada una octava arriba; la ENV 1 abre de golpe un lowpass resonante en cada nota y el LFO 1 lo hace oscilar, con distorsión suave.',
    helicopter:
      'Una forma de LFO propia corta el volumen; la ENV 2 acelera el LFO como un rotor que arranca.',
    'warehouse-lead':
      'Un lead de techno: el LFO 1 mueve la posición de wavetable, un LFO rápido en Fine añade aspereza y la ENV 3 cierra el filtro; distorsión, delay y reverb.',
    'sonar-ping':
      'Tres pings a los que responden un delay largo y la reverb; la ENV 2 mueve la banda de los ecos.',
    'zesty-drive-bass':
      'Un bajo mono a través de un paso bajo resonante casi cerrado en 70 Hz: ENV 2 lo abre de golpe casi cuatro octavas en cada nota y luego se asienta; después, distorsión suave y un delay ping-pong, y las notas solapadas se deslizan.',
    theremin:
      'Mono legato: cada nota se desliza hacia la siguiente (portamento de 150 ms), con una pausa para respirar en medio.',
    'sub-bass':
      'Un sub al estilo 808 para trap y hip hop, que se desliza entre notas solapadas; mejor con auriculares.',
  },
  faq: {
    h2: 'Preguntas frecuentes sobre el sintetizador online',
    items: [
      { q: '¿Chisper es gratis?', a: 'Sí. Chisper es gratis y no hace falta registrarse.' },
      {
        q: '¿Tengo que instalar algo?',
        a: 'No. Chisper funciona en el navegador: Chrome, Edge, Safari y Firefox, en el ordenador o en el móvil. Su motor de sonido está escrito en Rust y compilado a WebAssembly SIMD. Chrome en el ordenador tiene un modo de baja latencia.',
      },
      {
        page: 'midi',
        q: '¿Chisper funciona en un Chromebook, iPad o iPhone?',
        a: 'Sí. En un Chromebook, Chisper funciona en Chrome como en cualquier ordenador, también con teclados MIDI: sirve en los ordenadores del colegio o del trabajo donde no puedes instalar programas. En iPhone y iPad funciona en Safari (iOS 16.4 o posterior), en Android en Chrome; en el móvil tiene su propia disposición, con el teclado en una pantalla aparte. iOS no tiene Web MIDI: ahí toca con las teclas en pantalla.',
      },
      {
        page: 'midi',
        q: '¿Chisper funciona con mi teclado MIDI?',
        a: 'Sí. Chisper funciona con teclados MIDI en los navegadores con Web MIDI: Chrome, Edge, Opera y Firefox en el ordenador, Chrome en Android. Safari (y cualquier navegador en iPhone y iPad) no tiene Web MIDI: ahí toca con el teclado del ordenador o el piano en pantalla. Chisper lee notas, velocidad, pitch bend y MIDI Clock.',
      },
      {
        page: 'getting-started',
        q: '¿Chisper sirve para aprender síntesis?',
        a: 'Sí. Chisper muestra lo que hace cada control mientras lo giras: la onda que toca cada oscilador, las voces del unísono mientras mantienes Detune, la respuesta del filtro, las envolventes y los LFO como curvas con un punto de la nota que suena. Abre cualquier preset para ver cómo está hecho su sonido, cámbialo y oye la diferencia.',
      },
      {
        page: 'wavetables',
        q: '¿Puedo importar cualquier wavetable?',
        a: 'Sí. Chisper carga cualquier wavetable WAV con frames de 2048 muestras, de otros sintetizadores wavetable o de packs de wavetables (se lee su marca clm). También puedes crear una tabla a partir de un archivo de audio corto o dibujarla a mano.',
      },
      {
        q: '¿Chisper tiene un oscilador de ruido?',
        a: 'Sí. Junto a sus dos osciladores wavetable, cada voz de Chisper tiene un oscilador de ruido: 90 samples, desde ruido blanco, rosa y marrón hasta hi-hats, palmas, crepitar de vinilo y siseo de cinta, en bucle o una sola vez, a través del filtro de la voz.',
      },
      {
        q: '¿Chisper tiene piano roll?',
        a: 'Sí. Chisper tiene un piano roll para un clip en bucle de hasta 32 compases y 2048 notas. Graba desde un teclado MIDI, el teclado del ordenador o el piano en pantalla, dibuja y edita las notas y su velocidad, cuantízalas a la rejilla y comparte el clip con un enlace. En el móvil añades una nota con un toque.',
      },
      {
        q: '¿Puedo importar y exportar archivos MIDI?',
        a: 'Sí. Arrastra un archivo .mid (un Standard MIDI File de formato 0 o 1) al piano roll y elige sus pistas: su tempo y su nombre vienen con él. Exporta el clip como .mid para terminar la canción en cualquier DAW, como Ableton Live, FL Studio o Logic Pro.',
      },
      {
        q: '¿Puedo usar los sonidos en mis canciones?',
        a: 'Sí. Los sonidos que tocas en Chisper son tuyos para usarlos en tus canciones, también en lanzamientos comerciales.',
      },
      {
        page: 'getting-started',
        q: '¿Cómo comparto un sonido?',
        a: 'Guárdalo como preset y copia su enlace: quien lo abra oirá el mismo sonido, con cada control, modulación y efecto como los dejaste. Para compartir también una melodía, pulsa Share en el piano roll: el enlace abre el clip con sus notas y su tempo; si elegiste o guardaste un preset y no lo has cambiado desde entonces, abre también ese preset (el preset aleatorio con el que arranca Chisper no cuenta). Marca Default clip al guardar un preset y el preset se abrirá con su clip.',
      },
      {
        q: '¿Está disponible el código fuente?',
        a: 'Sí. El código fuente de Chisper está en GitHub, con la licencia PolyForm Noncommercial.',
      },
    ],
  },
  learn: {
    name: 'Aprende',
    nav: 'Artículos de Aprende',
  },
  sounds: {
    name: 'Diseño de sonido',
    nav: 'Artículos de diseño de sonido',
  },
  manual: {
    name: 'Manual',
    nav: 'Páginas del manual',
    breadcrumbs: 'Ruta de navegación',
    onThisPage: 'En esta página',
    prev: 'Anterior',
    next: 'Siguiente',
    tip: 'Consejo',
    note: 'Nota',
    tryIt: 'Pruébalo',
    updated: 'Actualizado',
    keyboard: {
      label: 'Las teclas del teclado del ordenador y las notas que tocan, en la octava 3 (por defecto)',
      black: 'Teclas negras',
      white: 'Teclas blancas',
      octave: 'Bajar y subir una octava',
    },
    compat: {
      browser: 'Navegador',
      any: 'Cualquiera',
      system: 'Sistema',
      midi: 'Teclado MIDI',
      latency: 'Elegir latencia',
      yes: 'Sí',
      no: 'No',
    },
  },
  packs: {
    name: 'Packs',
    meta: {
      title: 'Efectos de sonido gratis y loops libres de derechos | Chisper',
      description:
        'Efectos de sonido gratis para videojuegos y vídeos, y loops de house: alarmas, sirenas, notificaciones, glitch, whoosh, láser, magia y sonidos 8 bits.',
    },
    h1: 'Efectos de sonido gratis y loops',
    lead: 'Efectos de sonido libres de derechos para videojuegos, vídeos y apps, y loops para tus canciones: sonidos de alarma y de sirena, sonidos de notificación, efectos glitch, whoosh y transiciones, sonidos de caricaturas, de interfaz, de magia, láser y 8 bits, booms cinematográficos y un sample pack de house. Cada sonido es un preset de Chisper, un sintetizador gratis en el navegador: escúchalo aquí, ábrelo, cámbialo y descárgalo en WAV o MIDI para cualquier DAW, de FL Studio a Ableton Live y Logic Pro, sin cuenta.',
    nav: 'Packs por género',
    title: '{title} | Chisper',
    open: 'Abrir el pack en Chisper',
    openSound: 'Abrir {name} en Chisper',
    sounds: ['{count} sonido', '{count} sonidos'],
    loops: ['{count} loop', '{count} loops'],
    bars: ['compás', 'compases'],
    loop: 'Loop',
    loopTitle: 'Un loop sin cortes',
    coverAlt: 'La portada de {name}',
    fxHeading: 'Efectos de sonido',
    loopsHeading: 'Loops y sample packs de {genre}',
    licenseSfx:
      'Gratis y libres de derechos (CC0): úsalos en juegos, vídeos y apps, también comerciales, sin necesidad de dar crédito.',
    licenseLoops:
      'Gratis y libres de derechos: úsalos en tus canciones, también en lanzamientos comerciales, sin necesidad de dar crédito.',
    list: 'Escucha cada sonido',
    more: 'Más efectos de sonido y loops gratis',
    howTo:
      'Cada sonido es un preset del sintetizador con su clip: ábrelo y Chisper toca el clip. Cambia el sonido con sus controles y, en un ordenador, descárgalo con .wav y .mid en la ficha del preset: el sonido y sus notas, listos para cualquier DAW o juego.',
    player: 'Reproductor del pack',
    play: 'Reproducir',
    previous: 'Sonido anterior',
    next: 'Sonido siguiente',
    position: 'Posición en el sonido',
    mute: 'Silenciar',
    volume: 'Volumen',
    place: '{number} de {count}',
    preset: 'Preset {name}',
    macros: 'Macros',
  },
  footer: {
    source: 'Código en GitHub',
    follow: 'Síguenos',
    languages: 'Idiomas',
    privacy: 'Política de privacidad',
  },
  og: 'Sintetizador wavetable gratis',
};
