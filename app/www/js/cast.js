// Кто есть кто: известные фильмы и сериалы, словарь имён и поиск ролей в Википедии.
// Главное правило: в имена попадает только то, что есть в списке ролей или в словаре.
// Слово, которого там нет («Бже»), именем не станет, сколько бы раз оно ни прозвучало.

// Полное имя|как ещё зовут:английское имя. * — рассказчик: его по имени обычно не называют.
const FILMS = [
  [/бойцовск\S* клуб|fight club/i, 'Тайлер Дёрден|Тайлер|Дёрден:Tyler Durden|Tyler; Марла Сингер|Марла:Marla Singer|Marla; *Рассказчик|Корнелиус|Руперт:Narrator|Cornelius|Rupert; Роберт Полсон|Полсен|Боб|Большой Боб:Robert Paulson|Bob; Ангельское личико|Ангелочек:Angel Face; Лу:Lou; Рикки:Ricky; Хлоя:Chloe; Ричард Чеслер|Чеслер|Кеслер:Richard Chesler; Детектив Стерн|Стерн:Detective Stern'],
  [/матриц|matrix/i, 'Нео|Андерсон|Томас Андерсон:Neo|Anderson; Морфеус|Морфиус:Morpheus; Тринити:Trinity; Агент Смит|Смит:Agent Smith|Smith; Сайфер:Cypher; Танк:Tank; Пифия|Оракул:Oracle; Свитч:Switch; Эйпок:Apoc; Дозер:Dozer; Маус:Mouse; Ниоба:Niobe'],
  [/криминальн\S* чтив|pulp fiction/i, 'Винсент Вега|Винсент:Vincent Vega|Vincent; Джулс Уиннфилд|Джулс:Jules Winnfield|Jules; Мия Уоллес|Мия:Mia Wallace|Mia; Бутч Кулидж|Бутч:Butch Coolidge|Butch; Марселлас Уоллес|Марселлас:Marsellus Wallace|Marsellus; Фабиенн:Fabienne; Ланс:Lance; Джимми:Jimmie; Виктор Вульф|Вульф:Winston Wolfe|Wolf'],
  [/побег из шоушенка|shawshank/i, 'Энди Дюфрейн|Энди|Дюфрейн:Andy Dufresne|Andy; Рэд|Рыжий|Реддинг:Red; Сэмюэл Нортон|Нортон|Начальник тюрьмы:Samuel Norton|Norton; Байрон Хэдли|Хэдли|Хедли:Byron Hadley|Hadley; Брукс Хэтлен|Брукс:Brooks Hatlen|Brooks; Томми Уильямс|Томми:Tommy Williams|Tommy; Хейвуд:Heywood; Богс:Bogs'],
  [/форрест гамп|forrest gump/i, 'Форрест Гамп|Форрест|Гамп:Forrest Gump|Forrest; Дженни Карран|Дженни:Jenny Curran|Jenny; Лейтенант Дэн|Дэн Тейлор|Дэн:Lieutenant Dan|Dan; Бубба Блу|Бубба:Bubba Blue|Bubba; Миссис Гамп:Mrs. Gump'],
  [/кр[её]стн\S* отец|godfather/i, 'Вито Корлеоне|Дон Корлеоне|Вито:Vito Corleone|Vito; Майкл Корлеоне|Майкл:Michael Corleone|Michael; Сонни Корлеоне|Сонни:Sonny Corleone|Sonny; Том Хейген|Том:Tom Hagen|Tom; Фредо Корлеоне|Фредо:Fredo Corleone|Fredo; Кей Адамс|Кей:Kay Adams|Kay; Конни Корлеоне|Конни:Connie; Клеменца:Clemenza; Тессио:Tessio; Солоццо:Sollozzo'],
  [/^начало$|начало.*(2010|нолан)|inception/i, 'Доминик Кобб|Кобб|Дом:Dom Cobb|Cobb; Артур:Arthur; Ариадна:Ariadne; Имс:Eames; Сайто:Saito; Мол:Mal; Роберт Фишер|Фишер:Robert Fischer|Fischer; Юсуф:Yusuf'],
  [/интерстеллар|interstellar/i, 'Купер|Джозеф Купер|Куп:Cooper|Coop; Мёрф|Мёрфи:Murph|Murphy; Амелия Бранд|Бранд|Амелия:Amelia Brand|Brand; Профессор Бранд:Professor Brand; ТАРС:TARS; Дойл:Doyle; Ромилли:Romilly; Доктор Манн|Манн:Dr. Mann|Mann; Дональд:Donald; Том:Tom'],
  [/т[её]мн\S* рыцар|б[эе]тм[эе]н|dark knight|batman/i, 'Брюс Уэйн|Брюс|Уэйн|Бэтмен:Bruce Wayne|Bruce|Batman; Джокер:Joker; Альфред Пенниуорт|Альфред:Alfred; Джеймс Гордон|Гордон:James Gordon|Gordon; Харви Дент|Харви|Дент:Harvey Dent|Harvey|Dent; Рэйчел Доус|Рэйчел|Рейчел:Rachel Dawes|Rachel; Люциус Фокс|Люциус|Фокс:Lucius Fox|Lucius; Бэйн|Бейн:Bane; Селина Кайл|Селина:Selina Kyle|Selina'],
  [/гарри поттер|harry potter/i, 'Гарри Поттер|Гарри|Поттер:Harry Potter|Harry|Potter; Рон Уизли|Рон|Рональд:Ron Weasley|Ron; Гермиона Грейнджер|Гермиона|Грейнджер:Hermione Granger|Hermione; Альбус Дамблдор|Дамблдор|Альбус:Albus Dumbledore|Dumbledore; Северус Снегг|Снегг|Снейп|Северус:Severus Snape|Snape; Рубеус Хагрид|Хагрид:Hagrid; Драко Малфой|Малфой|Драко:Draco Malfoy|Malfoy|Draco; Минерва Макгонагалл|Макгонагалл:McGonagall; Волан-де-Морт|Волдеморт:Voldemort; Сириус Блэк|Сириус:Sirius Black|Sirius; Невилл Долгопупс|Невилл:Neville; Дадли:Dudley; Вернон Дурсль|Вернон:Vernon'],
  [/властелин колец|lord of the rings|хоббит|hobbit/i, 'Фродо Бэггинс|Фродо:Frodo Baggins|Frodo; Сэм Гэмджи|Сэм|Сэмуайз:Samwise|Sam; Гэндальф:Gandalf; Арагорн|Бродяжник:Aragorn|Strider; Леголас:Legolas; Гимли:Gimli; Боромир:Boromir; Пиппин|Перегрин:Pippin; Мерри|Мериадок:Merry; Голлум|Смеагол:Gollum|Smeagol; Бильбо Бэггинс|Бильбо:Bilbo Baggins|Bilbo; Галадриэль:Galadriel; Элронд:Elrond; Саруман:Saruman; Торин:Thorin; Теоден:Theoden; Эовин:Eowyn; Фарамир:Faramir'],
  [/зв[её]здн\S* войн|star wars/i, 'Люк Скайуокер|Люк|Скайуокер:Luke Skywalker|Luke; Хан Соло|Хан|Соло:Han Solo|Han; Лея Органа|Лея:Leia Organa|Leia; Дарт Вейдер|Вейдер:Darth Vader|Vader; Оби-Ван Кеноби|Оби-Ван|Бен Кеноби:Obi-Wan Kenobi|Obi-Wan; Йода:Yoda; Энакин Скайуокер|Энакин:Anakin Skywalker|Anakin; Падме Амидала|Падме:Padme; Чубакка|Чуи:Chewbacca|Chewie; Лэндо:Lando; Рей:Rey; Финн:Finn; Кайло Рен:Kylo Ren'],
  [/титаник|titanic/i, 'Джек Доусон|Джек|Доусон:Jack Dawson|Jack; Роза Дьюитт Бьюкейтер|Роза:Rose DeWitt Bukater|Rose; Кэл Хокли|Кэл|Хокли:Cal Hockley|Cal; Рут Дьюитт Бьюкейтер|Рут:Ruth; Молли Браун|Молли:Molly Brown|Molly; Капитан Смит:Captain Smith; Брок Ловетт:Brock Lovett; Лавджой:Lovejoy; Фабрицио:Fabrizio'],
  [/гладиатор|gladiator/i, 'Максимус:Maximus; Коммод:Commodus; Луцилла:Lucilla; Проксимо:Proximo; Джуба:Juba; Марк Аврелий:Marcus Aurelius; Гракх:Gracchus; Луций:Lucius; Квинт:Quintus'],
  [/назад в будущее|back to the future/i, 'Марти Макфлай|Марти|Макфлай:Marty McFly|Marty|McFly; Доктор Эмметт Браун|Док|Доктор Браун|Эмметт:Doc Brown|Doc|Emmett; Лоррейн Бейнс|Лоррейн:Lorraine; Джордж Макфлай|Джордж:George McFly|George; Бифф Таннен|Бифф:Biff Tannen|Biff; Дженнифер:Jennifer; Стрикленд:Strickland; Клара:Clara'],
  [/терминатор|terminator/i, 'Терминатор:Terminator; Сара Коннор|Сара:Sarah Connor|Sarah; Джон Коннор|Джон:John Connor|John; Кайл Риз|Кайл|Риз:Kyle Reese|Kyle|Reese; Майлз Дайсон|Дайсон|Майлз:Miles Dyson|Miles; Доктор Зильберман|Зильберман:Dr. Silberman; Т-1000:T-1000'],
  [/^леон\b|l[ée]on.*professional|^leon\b/i, 'Леон:Leon; Матильда:Mathilda; Норман Стэнсфилд|Стэнсфилд|Стэн:Stansfield|Stan; Тони:Tony'],
  [/во все тяжкие|breaking bad/i, 'Уолтер Уайт|Уолтер|Уолт|Хайзенберг:Walter White|Walter|Walt|Heisenberg; Джесси Пинкман|Джесси|Пинкман:Jesse Pinkman|Jesse; Скайлер Уайт|Скайлер:Skyler White|Skyler; Хэнк Шрейдер|Хэнк:Hank Schrader|Hank; Мари Шрейдер|Мари:Marie; Сол Гудман|Сол:Saul Goodman|Saul; Гус Фринг|Гус|Густаво:Gus Fring|Gus; Майк Эрмантраут|Майк:Mike Ehrmantraut|Mike; Уолтер-младший|Флинн:Walter Jr.|Flynn; Туко:Tuco'],
  [/игр[аы] престолов|game of thrones/i, 'Джон Сноу|Джон:Jon Snow|Jon; Дейенерис Таргариен|Дейенерис|Кхалиси:Daenerys Targaryen|Daenerys|Khaleesi; Тирион Ланнистер|Тирион:Tyrion Lannister|Tyrion; Серсея Ланнистер|Серсея:Cersei Lannister|Cersei; Джейме Ланнистер|Джейме:Jaime Lannister|Jaime; Арья Старк|Арья:Arya Stark|Arya; Санса Старк|Санса:Sansa Stark|Sansa; Эддард Старк|Нед:Eddard Stark|Ned; Бран Старк|Бран:Bran; Робб Старк|Робб:Robb; Кейтилин Старк|Кейтилин:Catelyn; Джорах Мормонт|Джорах:Jorah; Сэмвелл Тарли|Сэм:Samwell|Sam; Теон Грейджой|Теон:Theon; Джоффри:Joffrey; Варис:Varys; Мизинец|Петир:Littlefinger|Petyr'],
  [/очень странные дела|stranger things/i, 'Одиннадцать|Оди:Eleven|El; Майк Уилер|Майк:Mike Wheeler|Mike; Дастин Хендерсон|Дастин:Dustin Henderson|Dustin; Лукас Синклер|Лукас:Lucas Sinclair|Lucas; Уилл Байерс|Уилл:Will Byers|Will; Джойс Байерс|Джойс:Joyce Byers|Joyce; Джим Хоппер|Хоппер|Джим:Jim Hopper|Hopper; Нэнси Уилер|Нэнси:Nancy Wheeler|Nancy; Джонатан Байерс|Джонатан:Jonathan Byers|Jonathan; Стив Харрингтон|Стив:Steve Harrington|Steve; Макс:Max; Робин:Robin'],
  [/^друзья\b|^friends\b/i, 'Рэйчел Грин|Рэйчел|Рейчел|Рэйч:Rachel Green|Rachel|Rach; Росс Геллер|Росс:Ross Geller|Ross; Моника Геллер|Моника|Мон:Monica Geller|Monica; Чендлер Бинг|Чендлер:Chandler Bing|Chandler; Джоуи Триббиани|Джоуи|Джо:Joey Tribbiani|Joey; Фиби Буффе|Фиби|Фибс:Phoebe Buffay|Phoebe; Гантер:Gunther; Дженис:Janice'],
  [/доктор хаус|^хаус\b|house m\.? ?d/i, 'Грегори Хаус|Хаус|Грег:Gregory House|House|Greg; Джеймс Уилсон|Уилсон:James Wilson|Wilson; Лиза Кадди|Кадди|Лиза:Lisa Cuddy|Cuddy; Эрик Форман|Форман:Eric Foreman|Foreman; Роберт Чейз|Чейз:Robert Chase|Chase; Эллисон Кэмерон|Кэмерон:Allison Cameron|Cameron; Тринадцатая:Thirteen; Тауб:Taub; Катнер:Kutner'],
  [/шерлок|sherlock/i, 'Шерлок Холмс|Шерлок|Холмс:Sherlock Holmes|Sherlock|Holmes; Джон Ватсон|Ватсон|Уотсон|Джон:John Watson|Watson|John; Миссис Хадсон|Хадсон:Mrs. Hudson; Лестрейд|Грег Лестрейд:Lestrade; Майкрофт Холмс|Майкрофт:Mycroft Holmes|Mycroft; Джим Мориарти|Мориарти:Moriarty; Молли Хупер|Молли:Molly Hooper|Molly; Мэри Морстен|Мэри:Mary; Ирэн Адлер|Ирэн:Irene Adler|Irene'],
  [/^брат(\s*[12]|$|\s*\(|.*(1997|2000|балабанов))/i, 'Данила Багров|Данила|Данилка:Danila; Виктор Багров|Виктор|Витя|Татарин:Viktor; Немец|Гофман:Hoffman; Света:Sveta; Кэт:Kat; Круглый:Krugly; Илья Сетевой|Илья:Ilya; Константин Громов|Костя:Kostya; Ирина Салтыкова:Irina; Мэрилин:Marilyn; Даша:Dasha'],
  [/иван васильевич/i, 'Иван Васильевич Бунша|Бунша|Управдом:Bunsha; Иван Грозный|Царь:Ivan the Terrible; Шурик|Александр Тимофеев|Тимофеев:Shurik; Жорж Милославский|Милославский|Жорж:Miloslavsky; Зина|Зинаида:Zina; Якин:Yakin; Ульяна Андреевна|Ульяна:Ulyana; Феофан:Feofan; Антон Семёнович Шпак|Шпак:Shpak'],
  [/джентльмены удачи/i, 'Евгений Трошкин|Трошкин|Доцент|Евгений Иванович:Troshkin; Хмырь|Гаврила:Khmyr; Косой|Федя:Kosoy; Василий Алибабаевич|Али-Баба|Вася:Ali-Baba; Профессор Мальцев|Мальцев:Maltsev; Людмила:Lyudmila'],
  [/рик и морти|rick (and|&) morty/i, 'Рик Санчез|Рик:Rick Sanchez|Rick; Морти Смит|Морти:Morty Smith|Morty; Саммер Смит|Саммер:Summer Smith|Summer; Бет Смит|Бет:Beth Smith|Beth; Джерри Смит|Джерри:Jerry Smith|Jerry'],
  [/симпсон|simpsons/i, 'Гомер:Homer; Мардж:Marge; Барт:Bart; Лиза:Lisa; Мэгги:Maggie; Мистер Бёрнс|Бёрнс:Mr. Burns|Burns; Мо:Moe; Нед Фландерс|Нед:Ned; Апу:Apu; Милхаус:Milhouse; Смитерс:Smithers'],
  [/гриффин|family guy/i, 'Питер:Peter; Лоис:Lois; Мег:Meg; Крис:Chris; Стьюи:Stewie; Брайан:Brian; Куагмир:Quagmire; Джо:Joe; Кливленд:Cleveland'],
  [/футурам|futurama/i, 'Фрай:Fry; Лила:Leela; Бендер:Bender; Доктор Зойдберг|Зойдберг:Zoidberg; Эми:Amy; Гермес:Hermes; Профессор Фарнсворт|Профессор|Фарнсворт:Professor'],
  [/южн\S* парк|south park/i, 'Эрик Картман|Картман|Эрик:Cartman|Eric; Стэн:Stan; Кайл:Kyle; Кенни:Kenny; Баттерс:Butters; Рэнди:Randy'],
  [/гравити фолз|gravity falls/i, 'Диппер:Dipper; Мэйбл:Mabel; Стэн|Дядя Стэн:Stan; Зус:Soos; Венди:Wendy; Форд:Ford; Билл Шифр|Билл:Bill'],
  [/губка боб|spongebob/i, 'Губка Боб|Боб:SpongeBob; Патрик:Patrick; Сквидвард:Squidward; Мистер Крабс|Крабс:Mr. Krabs|Krabs; Сэнди:Sandy; Планктон:Plankton; Гэри:Gary'],
  [/время приключений|adventure time/i, 'Финн:Finn; Джейк:Jake; Принцесса Бубльгум|Бубльгум:Bubblegum; Марселин:Marceline; Снежный король|Саймон:Ice King|Simon'],
  [/смешарики/i, 'Крош:Krosh; Ёжик:Ezhik; Бараш:Barash; Нюша:Nyusha; Лосяш:Losyash; Копатыч:Kopatych; Совунья:Sovunya; Пин:Pin; Кар-Карыч|Карыч:Karych'],
  [/шрек|shrek/i, 'Шрек:Shrek; Осёл:Donkey; Фиона:Fiona; Лорд Фаркуад|Фаркуад:Farquaad; Кот в сапогах:Puss in Boots'],
];
const parse = s => s.split(';').map(x => {
  x = x.trim(); const tell = x[0] === '*', [ru, en = ''] = x.replace(/^\*/, '').split(':').map(y => y.split('|').map(z => z.trim()).filter(Boolean));
  return { ru, en: en.length ? en : ru, tell };
});
/** Роли на языке речи: [{ name, alias: [слова], tell }] */
export function castFor(title, ru) {
  const t = title.replace(/[._]+/g, ' ').trim(), f = FILMS.find(([re]) => re.test(t) || re.test(cleanTitle(title).title)); return f ? shape(parse(f[1]), ru) : null;
}
const shape = (list, ru) => list.map(c => { const v = ru ? c.ru : c.en; return { name: v[0], alias: v, tell: c.tell }; });
/** Название молчит, но в речи несколько раз звучат имена двух героев одного фильма */
export function castByTalk(said, ru) {
  let best = null, top = 0;
  for (const [, s] of FILMS) {
    const c = shape(parse(s), ru), hits = c.map(x => Math.max(0, ...x.alias.filter(a => a.length > 3 && !a.includes(' ') && !isName(a)).map(a => said.get(fold(a)) || 0))).filter(n => n >= 3);
    const plain = c.slice(0, 2).every(x => x.alias.some(a => (said.get(fold(a)) || 0) >= 3));
    const n = hits.length * 2 + (plain ? 2 : 0); if ((hits.length >= 2 || plain) && n > top) { top = n; best = c; }
  }
  return best;
}

export const fold = s => s.toLowerCase().replaceAll('ё', 'е');
const NAMES = new Set(fold('алекс александр александра алексей алёна алена алина алиса алла альберт анатолий анастасия ангелина андрей анжела анна аня антон антонина арина аркадий арсений артём артур ася богдан борис боря вадим валентин валентина валера валерий валерия валя ваня варвара варя василий василиса вася вера вероника виктор виктория вика виталий витя влад владимир владислав вова володя всеволод вячеслав галина галя геннадий гена георгий герман глеб гоша григорий гриша давид даниил данил данила даня дарья даша денис дина дима дмитрий евгений евгения ева егор екатерина елена елизавета жанна женя захар зина зинаида зоя иван игнат игорь илья инга инна ира ирина карина катя катерина кирилл клавдия коля константин костя кристина ксения ксюша лара лариса лев леонид лёша леша лена лёня леня лида лидия лиза лина люба любовь людмила люда люся макар максим макс маргарита марат марина мария марк матвей маша миша михаил надя надежда наташа наталья настя никита николай нина оксана олег олеся ольга оля павел паша петя пётр полина прохор раиса рая рита рома роман руслан савелий саша света светлана семён сергей серёжа слава соня софия софья стас станислав степан стёпа таисия тамара таня татьяна тимофей тимур толя тоня трофим ульяна фёдор федя фаина филипп эдик эдуард эльвира элла эмма юлия юля юра юрий яна яков ярослав яша лёха саня димон серёга колян вован толик славик игорёк машка наташка дашка '
  + 'абигейл агата адам айзек айрис алан алекса алисия альфред аманда амелия анджела анджело анри антонио арнольд арчи аманда бакстер барбара барни барри бартоломью беатрис белла бен бенджамин бенни бернард бернис бет бетти билл билли бобби боб брайан брендан бренда брендон бриджит брук брэд брэндон брюс вайолет ванесса верджил вероника винсент вивиан вильям вирджиния вито габриэль гарольд гарри гас генри глен глория говард гордон грег грета грейс грэм гэвин гэри дадли дайана даллас дана дастин деб дебора дейзи дейв деннис дерек джейк джейкоб джеймс джейми джейн джейсон джек джеки джеральд джереми джерри джесси джессика джеф джефф джил джилл джим джимми джина джо джоан джоанна джон джонатан джонни джордан джордж джорджия джош джошуа джоуи джуди джудит джулиан джулия дэвид дэн дэниел дэнни дэрил ева зак зои изабель изабелла ирэн итан кайл калеб кара карен карл карла карлос кармен кейси кейт кейтлин кевин кен кенни келли ким кимберли клара клайв клиффорд клэр кларк клод колин кони конни коннор корнелиус крейг крис кристиан кристина кристофер кэл кэрол кэролайн кэти кэтрин ларри лаура лекси леонард лиам лили линда лиона лиззи логан лорен лоренцо луис луиза лукас люк люси люсьен майк майкл майлз макс малькольм марвин марго марио марла марта мартин марти матильда маркус меган мегги мелани мелисса мередит мик мила миранда митч мишель молли моника морган моррис морти мэг мэгги мэри мэтт мэттью нанси натали натан нейт нейтан нед нил ник николас николь нолан нора норман нэнси оливер оливия оскар отто оуэн памела патрик патриция пейдж пенни пит питер пол полли престон рауль ребекка реджи рейчел рене рик рикки рита ричард роб роберт робин роджер роза розмари рой рональд рон росс рут рэй рэйчел рэндалл рэнди сабрина саймон саманта саммер санчез сара себастьян сесилия сид сидни симон синди скотт софи спенсер стейси стелла стив стивен стефан стэн стэнли стюарт сьюзан сэм сэмюэл сэнди тайлер тара тед тейлор тереза терри тесса тим тимоти тина тоби тодд том томас томми тони трейси тревис трейси тревор трэвис тэд уилл уильям уолт уолтер уэйн феликс фил филип фиона флора фрэд фред фредди фрэнк фрэнсис франсуа фрэнки фрэнсин ханна хлоя харви хейли хелен хенк хью хэнк чак чарли чарльз честер чед чендлер челси шейн шарлотта шерил шон шейла эбби эбигейл эван эд эдвард эдди эдгар эйвери эйден эйлин эйми элейн элен элиза элизабет элис элисон эллен эллиот элли эмили эмма эми энди энтони эндрю энн энни эрик эрика эрин эрл эстер этан юджин '
  + 'adam aaron abby alan albert alex alexander alice allison amanda amber amy andrea andrew andy angela ann anna anne annie anthony arthur ashley barbara barry ben benjamin beth betty bill billy bob bobby brad brandon brenda brian bruce caleb carl carla carol caroline catherine charles charlie chelsea chloe chris christian christina christopher claire clara clark cole colin connor craig cynthia dan daniel danny dave david dean debbie deborah dennis derek diana donald donna doug dylan ed eddie edgar edward elaine eleanor elena elizabeth ellen elliot emily emma eric erica erin ethan eva evan felix fiona frank fred gabriel gary george gina gloria grace greg hannah harold harry harvey heather helen henry holly howard hugh ian isaac isabella jack jackie jacob jake james jamie jane janet jason jeff jennifer jenny jeremy jerry jesse jessica jill jim jimmy joan joe joey john johnny jonathan jordan joseph josh joshua judy julia julian julie justin karen kate katherine kathy katie keith kelly ken kenny kevin kim kyle larry laura lauren leah leo leon leonard liam lily linda lisa logan louis lucas lucy luke lydia maggie marcus margaret maria marie mark marla martha martin mary matt matthew max megan melissa michael michelle miguel mike miles molly monica morgan morty nancy natalie nate nathan neil nicholas nick nicole noah nora norman oliver olivia oscar owen pam patricia patrick paul penny pete peter phil philip rachel ralph randy ray rebecca richard rick ricky rita rob robert robin roger ron rose ross roy russell ruth ryan sally sam samantha samuel sandra sara sarah scott sean seth sharon simon sophia sophie stacy stan stanley stella stephanie stephen steve steven stuart summer susan taylor ted teresa terry tim timothy tina todd tom tommy tony tracy travis trevor troy tyler vanessa vera victor victoria vincent virginia walter wayne wendy will william zach zoe '
  + 'андрій богдана василь ганна дмитро іван ірина катерина лесь леся марічка микола михайло назар наталя олександр олена олексій остап петро сашко сергій соломія тарас юлія юрій ярина').split(' '));
export const isName = w => NAMES.has(fold(w));

/** «Fight.Club.1999.BDRip.1080p» → «Fight Club», год 1999 */
export function cleanTitle(s) {
  let t = s.replace(/\.(mkv|mp4|mov|avi|webm)$/i, '').replace(/[._]+/g, ' ').replace(/\[[^\]]*\]/g, ' '), year = null;
  const y = /[\s(]((?:19|20)\d\d)\b/.exec(t); if (y && y.index > 1) { year = y[1]; t = t.slice(0, y.index); }
  t = t.split(/\b(?:s\d\d?e\d+|s\d\d|сезон|серия|season|episode|2160p|1080p|720p|480p|bd-?rip|web-?dl|web-?rip|hd-?rip|dvd-?rip|blu-?ray|x26[45]|h ?26[45]|hevc|dub|lostfilm)\b/i)[0];
  return { title: t.replace(/[([{].*$/, '').replace(/\s+/g, ' ').replace(/[\s-]+$/, '').trim(), year };
}

// ---------- Википедия ----------
const LINK = /^(?:де|фон|ван|дер|ди|да|ля|ла|из|эль|аль|бен|the|of|de|van|von|der|la|di|da|le|el|al)$/, RANK = /^(?:доктор|мистер|миссис|мисс|лейтенант|капитан|сержант|детектив|агент|профессор|полковник|майор|генерал|тётя|дядя|дед|дедушка|бабушка|барон|граф|король|королева|принц|принцесса|мнимый|подставная|вторая|первый|молодой|молодая|юный|юная|dr\.?|mr\.?|mrs\.?|miss|captain|detective|agent|professor|young|old)$/i;
/** Имя героя из строки «роль»: описания вроде «начальник тюрьмы» именем не считаются. null — это не имя. */
export function roleName(raw) {
  const nick = [], names = [];
  for (let part of raw.replace(/\([^)]*\)/g, ' ').split(/\s*[/;]\s*|,\s|\s(?:a\.k\.a\.|также|он же|она же)\s/).slice(0, 3)) {
    part = part.replace(/[«"“]([^»"”]+)[»"”]/g, (m, n) => { nick.push(n.trim()); return ' '; }).trim();
    let w = part.split(/\s+/).filter(Boolean); while (w.length > 1 && RANK.test(w[0]) && !/^\p{Lu}/u.test(w[0])) w.shift();
    if (w.length === 3 && /(вич|вна|ична)$/.test(w[1])) w = [w[0], w[2]]; // «Надежда Михайловна Лапшина» → «Надежда Лапшина»
    const n = w.join(' '); if (!w.length || w.length > 4 || n.length < 3 || n.length > 36) { if (!names.length) return null; continue; }
    if (!w.every(x => LINK.test(x) || /^\p{Lu}[\p{L}’'.-]*$/u.test(x)) || !/[аеёиоуыэюяіїєaeiouy]/i.test(n)) { if (!names.length) return null; continue; }
    names.push(n);
  }
  if (!names.length) return null;
  const all = [...names, ...nick]; return { name: names[0], alias: [...new Set([...all, ...all.flatMap(n => n.split(' ')).filter(x => x.length > 2 && /^\p{Lu}/u.test(x))])] };
}
const plain = s => s.replace(/<ref[^>]*\/>|<ref[\s\S]*?<\/ref>|<!--[\s\S]*?-->/g, '').replace(/\{\{(?:nobr|нп\d?|iw|не переведено \d?|s|comment)\|(?:[^|{}]*\|)??([^|{}]+)[^{}]*\}\}/gi, '$1').replace(/\{\{(?!\s*ВРолях\s*\|)[^{}]*\}\}/gi, '').replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/<[^>]+>/g, ' ').replace(/'{2,}/g, '').replace(/&nbsp;/g, ' ').replace(/[ \t]+/g, ' ');
/** Раздел «В ролях» из текста статьи → имена героев */
export function rolesFrom(wiki, ru) {
  const at = wiki.search(ru ? /^=+\s*(в\s+(главных\s+)?ролях|актёры|роли|в ролях[^=]*|актёрский состав|персонажи|роли озвучивали)[^=]*=+\s*$/im : /^=+\s*(voice )?cast[^=]*=+\s*$/im), out = [];
  if (at < 0) return out;
  const head = /^=+/.exec(wiki.slice(at))[0].length, body = wiki.slice(at).replace(/^.*\n/, ''), end = body.search(new RegExp(`^={2,${head}}[^=]`, 'm')), text = plain(end < 0 ? body : body.slice(0, end));
  const add = raw => {
    raw = raw.trim(); if (/^(главный герой[,\s]+)?(рассказчик|(the )?narrator)/i.test(raw)) { const n = ru ? 'Рассказчик' : 'Narrator'; if (!out.some(x => x.tell)) out.push({ name: n, alias: [n], tell: true }); return; }
    const r = roleName(raw.replace(/^the\s+/i, '')); if (r && !out.some(x => x.name === r.name)) out.push({ ...r, tell: false });
  };
  // {{ВРолях|актёр|описание|роль|пояснение}}: строка — герой
  for (const m of text.matchAll(/\{\{\s*ВРолях\s*\|([^{}]*)\}\}/gi)) { const v = m[1].split('|'); if (v[2]?.trim()) add(v[2]); }
  for (const l of text.split('\n')) {
    if (/^\s*[*#:]/.test(l)) { const m = ru ? /\s[—–-]\s(.+)$/.exec(l) : /\sas\s(.+?)(?::|$)/.exec(l); if (m) add(m[1]); }
    else if (/^\s*\|/.test(l) && !/^\s*\|[-}]/.test(l)) { const c = l.replace(/^\s*\|/, '').split('||').map(x => x.trim()); if (c.length > 1) add(c[1]); }
  }
  return out.slice(0, 30);
}
/** Роли фильма по названию файла. null — не нашли или нет сети. */
export async function lookup(name, ru, signal) {
  const { title, year } = cleanTitle(name); if (title.length < 3) return null;
  const W = `https://${ru ? 'ru' : 'en'}.wikipedia.org/w/api.php?format=json&formatversion=2&origin=*&`, get = async q => (await fetch(W + new URLSearchParams(q), { signal })).json();
  const hits = (await get({ action: 'query', list: 'search', srlimit: 5, srsearch: `${title} ${year || ''} ${ru ? 'фильм' : 'film'}` })).query?.search || [], words = fold(title).split(/[^\p{L}\d]+/u).filter(w => w.length > 2);
  for (const h of hits.slice(0, 4)) {
    const w = (await get({ action: 'parse', page: h.title, prop: 'wikitext', redirects: 1 })).parse?.wikitext || '', top = fold(h.title + ' ' + w.slice(0, 3000));
    // Статья должна быть именно про этот фильм: совпадает её заголовок или название в карточке фильма.
    const same = x => fold(x).replace(/\(.*$/, '').replace(/[^\p{L}\d]+/gu, ' ').trim(), me = same(title), card = plain(w.slice(0, 6000)).split('\n').filter(l => /^\s*\|/.test(l) && l.includes('=')).map(l => same(l.slice(l.indexOf('=') + 1)));
    if (same(h.title) !== me && !card.includes(me)) continue;
    if (!words.every(x => top.includes(x)) || (year && !top.includes(year)) || !/фильм|сериал|film|series/i.test(top)) continue;
    const c = rolesFrom(w, ru); if (c.length > 1) return c;
  }
  return null;
}
