// Russian: public site (header, footer, /welcome, /pricing, support), sign-in, sign-up, password reset, /join, /start.
// Keys are the exact English source text. Glossary and rules: docs/i18n.md.
// The legal pages' Russian translations are whole documents in src/components/legal/ru/ (not keyed here).
import type { Dictionary } from "../types";

const siteAuth: Dictionary = {
  // Site header and footer
  "Skip to content": "Перейти к содержимому",
  "Open menu": "Открыть меню",
  "Close menu": "Закрыть меню",
  Site: "Сайт",
  "Site menu": "Меню сайта",
  "How it works": "Как это работает",
  Trades: "Виды работ",
  Pricing: "Цены",
  Questions: "Вопросы",
  "Open the app": "Открыть приложение",
  "Sign in": "Войти",
  "Start free trial": "Попробовать бесплатно",
  Product: "Продукт",
  "Your team": "Ваша команда",
  "Join your team": "Присоединиться к команде",
  Support: "Поддержка",
  Legal: "Правовая информация",
  "Terms of Service": "Условия использования",
  "Privacy Policy": "Политика конфиденциальности",
  Subprocessors: "Субподрядчики по обработке данных",
  "Data Processing Addendum": "Соглашение об обработке данных",
  Security: "Безопасность",
  Accessibility: "Доступность",
  "Plans, counts, quotes, invoices and field work for electrical, low-voltage and specialty contractors.":
    "Планы, подсчёт, сметы, счета и работа на объекте — для подрядчиков по электрике, слаботочным и другим системам.",
  "Try it without an account": "Попробовать без аккаунта",
  "Your account was deleted and this device was cleared.": "Ваш аккаунт удалён, данные на этом устройстве очищены.",
  Dismiss: "Закрыть",

  // Legal pages (chrome; the documents themselves are in src/components/legal/ru/)
  DPA: "Обработка данных",
  Effective: "Действует с",
  "Last updated": "Обновлено",
  "On this page": "На этой странице",
  "Checking {product}’s servers…": "Проверяем серверы {product}…",
  "All systems operational": "Все системы работают",
  "Some services are having problems. Your work is saved on your device and will sync when they recover.":
    "В работе некоторых сервисов есть проблемы. Ваша работа сохранена на устройстве и синхронизируется, когда они восстановятся.",
  "Can’t reach {product} from this device. Check your connection; {product} keeps working offline.":
    "С этого устройства нет связи с {product}. Проверьте подключение — {product} продолжает работать офлайн.",

  // Auth pages (AuthShell, sign-in, sign-up, reset)
  Terms: "Условия",
  Privacy: "Конфиденциальность",
  "Show password": "Показать пароль",
  "Hide password": "Скрыть пароль",
  "Loading…": "Загрузка…",
  Email: "Эл. почта",
  Password: "Пароль",
  "Forgot password?": "Забыли пароль?",
  or: "или",
  "Check your email": "Проверьте почту",
  "Back to sign in": "Назад ко входу",
  "Accounts aren’t available here": "Аккаунты здесь недоступны",
  "This copy of {product} isn’t connected to the cloud. Your jobs are saved on this device.":
    "Эта копия {product} не подключена к облаку. Ваши объекты сохраняются на этом устройстве.",
  "That link has expired or was already used. Sign in with your password, or send a new link.":
    "Срок действия ссылки истёк, или она уже использована. Войдите с паролем или отправьте новую ссылку.",
  "Enter your email address first, then press “Email me a sign-in link”.":
    "Сначала введите адрес электронной почты, затем нажмите «Прислать ссылку для входа».",
  "Opening {product}…": "Открываем {product}…",
  "If {email} has a {product} account, a sign-in link is on its way. Open it on the device you want to use. It can take a few minutes — check spam too.":
    "Если у {email} есть аккаунт {product}, ссылка для входа уже в пути. Откройте её на том устройстве, где хотите работать. Письмо может идти несколько минут — проверьте и «Спам».",
  "New to {product}?": "Впервые в {product}?",
  "Welcome back. Sign in to sync your jobs across iPad, iPhone and the web.":
    "С возвращением! Войдите, чтобы синхронизировать объекты между iPad, iPhone и веб-версией.",
  "Email confirmed. Sign in to finish setting up.": "Почта подтверждена. Войдите, чтобы завершить настройку.",
  "Email me a sign-in link": "Прислать ссылку для входа",
  "Got an invite from your company?": "Получили приглашение от своей компании?",

  "There’s already an account with this email. {signIn} or {reset}.": "Аккаунт с этой почтой уже есть. {signIn} или {reset}.",
  "reset your password": "сбросить пароль",
  "Your login is ready, but setting up {company} didn’t finish: {error} Press the button to try again.":
    "Аккаунт создан, но настройка компании «{company}» не завершилась: {error} Нажмите кнопку, чтобы попробовать снова.",
  "Sign-up isn’t available here": "Регистрация здесь недоступна",
  "This copy of {product} isn’t connected to the cloud, so there are no accounts. You can still use it on this device.":
    "Эта копия {product} не подключена к облаку, поэтому аккаунтов нет. Но ею можно пользоваться на этом устройстве.",
  "You’re already signed in": "Вы уже вошли",
  "Signed in as {email}.": "Вы вошли как {email}.",
  "Signed in as {email}": "Вы вошли как {email}",
  "Open {product}": "Открыть {product}",
  "Sign out to create another company": "Выйти, чтобы создать другую компанию",
  "Have an account?": "Уже есть аккаунт?",
  "Start your free trial": "Начните бесплатный пробный период",
  "{n} day of everything in {product}. Set up your company now and invite your crew when you’re ready.": {
    one: "{n} день полного доступа к {product}. Настройте компанию сейчас, а бригаду пригласите, когда будете готовы.",
    few: "{n} дня полного доступа к {product}. Настройте компанию сейчас, а бригаду пригласите, когда будете готовы.",
    many: "{n} дней полного доступа к {product}. Настройте компанию сейчас, а бригаду пригласите, когда будете готовы.",
  },
  "What does your company do?": "Чем занимается ваша компания?",
  "Pick one or more — the first is your main trade. It sets up your device menu, catalog, wire types and checklists. You can change it later in Settings.":
    "Выберите один или несколько — первый станет основным видом работ. От него зависят меню устройств, каталог, типы кабеля и чек-листы. Позже это можно изменить в настройках.",
  "Company name": "Название компании",
  "Your name": "Ваше имя",
  "First and last name": "Имя и фамилия",
  "Work email": "Рабочая почта",
  "I agree to the {terms} and {privacy}.": "Я принимаю {terms} и {privacy}.",
  "Setting up your company…": "Настраиваем вашу компанию…",
  "Try again": "Попробовать снова",
  "Create company account": "Создать аккаунт компании",
  "Joining your company’s team?": "Присоединяетесь к команде своей компании?",
  "Use your invite code": "Введите код приглашения",
  "We sent a confirmation link to {email}. Open it on any device — phone, tablet or computer — and sign in. We’ll finish setting up {company} for you.":
    "Мы отправили ссылку для подтверждения на {email}. Откройте её на любом устройстве — телефоне, планшете или компьютере — и войдите. Мы завершим настройку компании «{company}» за вас.",
  "It can take a few minutes to arrive.": "Письмо может идти несколько минут.",
  "Check spam or promotions if you don’t see it.": "Если его нет, проверьте «Спам» и «Промоакции».",
  "I’ve confirmed — sign in": "Почта подтверждена — войти",
  "Sent again. Give it a few minutes.": "Отправили ещё раз. Подождите несколько минут.",
  "Resend the email": "Отправить письмо ещё раз",

  "That reset link has expired or was already used. Send yourself a new one below.":
    "Срок действия ссылки для сброса истёк, или она уже использована. Отправьте себе новую ниже.",
  "Couldn’t open that reset link. Send yourself a new one below and open it in this browser.":
    "Не удалось открыть ссылку для сброса. Отправьте себе новую ниже и откройте её в этом браузере.",
  "This copy of {product} isn’t connected to the cloud, so there’s no password to reset.":
    "Эта копия {product} не подключена к облаку, поэтому пароля для сброса нет.",
  "Password updated": "Пароль обновлён",
  "Use your new password to sign in on the iPad, iPhone and web.": "Входите с новым паролем на iPad, iPhone и в веб-версии.",
  "Continue to {product}": "Перейти в {product}",
  "Choose a new password": "Придумайте новый пароль",
  "For {email}.": "Для {email}.",
  "Use at least {n} character.": {
    one: "Используйте не менее {n} символа.",
    few: "Используйте не менее {n} символов.",
    many: "Используйте не менее {n} символов.",
  },
  "The two passwords don’t match.": "Пароли не совпадают.",
  "Choose a password you haven’t used before.": "Выберите пароль, который вы раньше не использовали.",
  "New password": "Новый пароль",
  "Repeat new password": "Повторите новый пароль",
  "The two passwords don’t match yet.": "Пароли пока не совпадают.",
  "Save new password": "Сохранить новый пароль",
  "Opening your reset link…": "Открываем ссылку для сброса…",
  "If {email} has a {product} account, a reset link is on its way.": "Если у {email} есть аккаунт {product}, ссылка для сброса уже в пути.",
  "The email may take a few minutes to arrive — check spam too.": "Письмо может идти несколько минут — проверьте и «Спам».",
  "Open the link in this browser to choose a new password.": "Откройте ссылку в этом браузере, чтобы задать новый пароль.",
  "Use a different email": "Указать другую почту",
  "Reset your password": "Сброс пароля",
  "Enter the email you sign in with and we’ll send you a link to choose a new password. It may take a few minutes to arrive.":
    "Введите почту, с которой входите, и мы пришлём ссылку для нового пароля. Письмо может идти несколько минут.",
  "Enter a valid email address.": "Введите корректный адрес электронной почты.",
  "Send reset link": "Отправить ссылку для сброса",

  // Account deletion: confirm it's you (the dialog itself is in Settings)
  "Not connected to the cloud.": "Нет подключения к облаку.",
  "Sign out, sign in again, then delete your account.": "Выйдите, войдите снова и затем удалите аккаунт.",
  "Enter your password.": "Введите пароль.",
  "That password isn’t right. Try again, or type your email instead.": "Неверный пароль. Попробуйте ещё раз или введите вместо него свою почту.",
  "Type the email you sign in with.": "Введите почту, с которой входите.",
  "Your sign-in has expired. Sign out, sign in again, then delete your account.":
    "Сеанс истёк. Выйдите, войдите снова и затем удалите аккаунт.",
  "Confirm it’s you": "Подтвердите, что это вы",
  "Your sign-in has expired. Enter your password to continue.": "Сеанс истёк. Введите пароль, чтобы продолжить.",
  "To keep your account safe, enter your password again.": "Для защиты аккаунта введите пароль ещё раз.",
  "Your password": "Ваш пароль",
  "The email you sign in with": "Почта, с которой вы входите",
  "No password? Type your email instead": "Нет пароля? Введите почту",
  "Use my password instead": "Ввести пароль",

  // /join
  "That code isn’t valid any more. It may have been used already, revoked, or it’s older than 14 days. Ask whoever invited you for a new one.":
    "Этот код больше не действует: его уже использовали, отозвали или ему больше 14 дней. Попросите новый у того, кто вас пригласил.",
  "Enter the code from your invite — it looks like K7QM-XR4T-PA.": "Введите код из приглашения — он выглядит так: K7QM-XR4T-PA.",
  "Teams aren’t available on this server": "На этом сервере команды недоступны",
  "This copy of {product} isn’t connected to the cloud, so there’s no team to join here. Ask your office for the {product} link they use.":
    "Эта копия {product} не подключена к облаку, поэтому присоединиться здесь не к кому. Спросите в офисе, по какой ссылке они открывают {product}.",
  "Checking your invite…": "Проверяем приглашение…",
  "Join your company on {product}": "Присоединитесь к своей компании в {product}",
  "Enter the invite code you got by text or email.": "Введите код приглашения из SMS или письма.",
  "Invite code": "Код приглашения",
  Continue: "Продолжить",
  "Already set up?": "Уже всё настроено?",
  "Go to your jobs": "Перейти к объектам",
  "You’re invited to join": "Вас приглашают в",
  "your company": "вашу компанию",
  "as {role}": "в роли: {role}",
  "Please accept the Terms and Privacy Policy.": "Пожалуйста, примите Условия использования и Политику конфиденциальности.",
  "That email and password don’t match an account. Check them, or create a new login.":
    "Нет аккаунта с такой почтой и паролем. Проверьте их или создайте новый аккаунт.",
  "You already have a {product} account with this email. Sign in with its password to join.":
    "У вас уже есть аккаунт {product} с этой почтой. Войдите с его паролем, чтобы присоединиться.",
  "You already have an account with this email. Choose “I have an account” and sign in.":
    "У вас уже есть аккаунт с этой почтой. Выберите «У меня есть аккаунт» и войдите.",
  "You’re already on {team} as {email}.": "Вы уже в команде «{team}» как {email}.",
  "You’re signed in as {email}, which is already on {team}. Leave that team in Settings → Team first, or sign out and use a different email.":
    "Вы вошли как {email}, а этот аккаунт уже состоит в {team}. Сначала выйдите из той команды в разделе «Настройки → Команда» или выйдите из аккаунта и используйте другую почту.",
  "another team": "другой команде",
  "Open jobs": "Открыть объекты",
  "Your team sees this when they give you tasks, and it’s on the photos you take.":
    "Его видит команда, когда назначает вам задачи, и оно указывается на ваших фото.",
  "You’ll join as {name}.": "Вы присоединитесь как {name}.",
  Change: "Изменить",
  "Checking sign-in…": "Проверяем вход…",
  "Joining as {email}.": "Присоединяетесь как {email}.",
  "Not you?": "Это не вы?",
  "Join {team}": "Присоединиться к «{team}»",
  "Join the team": "Присоединиться к команде",
  "New to {product}": "Впервые в {product}",
  "I have an account": "У меня есть аккаунт",
  "Choose a password": "Придумайте пароль",
  "At least {n} character": {
    one: "Не менее {n} символа",
    few: "Не менее {n} символов",
    many: "Не менее {n} символов",
  },
  "You’ll use this email and password on the iPad and iPhone app too.": "Эти почта и пароль подойдут и для приложения на iPad и iPhone.",
  "Creating your login…": "Создаём аккаунт…",
  "Create login & join": "Создать аккаунт и присоединиться",
  "Signing in…": "Входим…",
  "Sign in & join": "Войти и присоединиться",
  "Use a different code": "Ввести другой код",
  "You’re signed in and on {team}.": "Вы вошли и состоите в команде «{team}».",
  "Check your email to finish": "Проверьте почту, чтобы завершить",
  "Your login is made, but it won’t work until you confirm it. We sent a confirmation link to {email}.":
    "Аккаунт создан, но заработает только после подтверждения. Мы отправили ссылку для подтверждения на {email}.",
  "Open the email from {product} and tap the confirmation link.": "Откройте письмо от {product} и нажмите ссылку для подтверждения.",
  "Sign in with your password — you’ll join {team} automatically.": "Войдите с паролем — вы автоматически присоединитесь к {team}.",
  "the team": "команде",
  "Nothing after a few minutes? Check spam. Already had a {product} account with this email? Just sign in below with its password.":
    "Через несколько минут ничего нет? Проверьте «Спам». Уже был аккаунт {product} с этой почтой? Просто войдите ниже с его паролем.",
  "Your email isn’t confirmed yet. Open the link in the email first.": "Почта ещё не подтверждена. Сначала откройте ссылку из письма.",
  "You’re on {team}": "Вы в команде «{team}»",
  "You’re on the team": "Вы в команде",
  "{open} to see every team job. They download in the background — give it a moment the first time.":
    "{open}, чтобы увидеть все объекты команды. Они загружаются в фоне — в первый раз это может занять немного времени.",
  "Open Jobs": "Откройте «Объекты»",
  "{where}, install {product} and sign in with {email} and the same password.":
    "{where} установите {product} и войдите с {email} и тем же паролем.",
  "On iPad or iPhone": "На iPad или iPhone",
  "the same email": "той же почтой",
  "Prices, estimates and Billdu stay with the office, so you won’t see them.": "Цены, сметы и Billdu остаются у офиса, поэтому вы их не увидите.",
  "Team settings": "Настройки команды",

  // /start: first-run checklist, technicians' start, "Set up your company"
  "Your business": "Ваша компания",
  "Name, phone and logo for your estimates and client proposals.": "Название, телефон и логотип для смет и других документов клиентам.",
  "Upload your first floor plan": "Загрузите первый план этажа",
  "Start a job and add the plan — a PDF or a photo of it.": "Создайте объект и добавьте план — PDF или его фото.",
  "Invite your team": "Пригласите команду",
  "Office staff and technicians each get their own login.": "У каждого офисного сотрудника и монтажника свой аккаунт.",
  "Get the iPad and iPhone app": "Установите приложение для iPad и iPhone",
  "Walk the site with the plan; it all syncs to the office.": "Обходите объект с планом — всё синхронизируется с офисом.",
  "Setting up {company}…": "Настраиваем {company}…",
  "Welcome to {team}": "Добро пожаловать в «{team}»",
  "Welcome to the team": "Добро пожаловать в команду",
  "Your jobs, plans, tasks and photos are ready. Use the app on site; this website works too.":
    "Ваши объекты, планы, задачи и фото готовы. На объекте пользуйтесь приложением; этот сайт тоже работает.",
  "Get the app": "Установите приложение",
  "My tasks": "Мои задачи",
  "{n}-day free trial": {
    one: "{n} день бесплатно",
    few: "{n} дня бесплатно",
    many: "{n} дней бесплатно",
  },
  "{team} is ready": "Компания «{team}» готова к работе",
  "Welcome to {product}": "Добро пожаловать в {product}",
  "Four quick steps and you’re ready for your next walkthrough. You can come back to this any time.":
    "Четыре коротких шага — и вы готовы к следующему обходу объекта. Вернуться к ним можно в любое время.",
  "All done": "Всё готово",
  "{done} of {total} done": "Готово {done} из {total}",
  "Hide this checklist": "Скрыть этот список",
  "Go to jobs": "К объектам",
  "Get set up · {done} of {total}": "Настройка · {done} из {total}",
  "Next: {step}": "Дальше: {step}",
  "Hide the setup checklist": "Скрыть список настройки",
  Hide: "Скрыть",
  Done: "Готово",
  "Saved on this device. It goes to your team when you’re back online.": "Сохранено на этом устройстве. Команда получит изменения, когда появится связь.",
  "Business details saved": "Данные компании сохранены",
  "Business name": "Название компании",
  Phone: "Телефон",
  "Email on estimates": "Почта в сметах",
  Website: "Сайт",
  "Your logo": "Ваш логотип",
  "No logo": "Нет логотипа",
  "Change logo": "Сменить логотип",
  "Upload logo": "Загрузить логотип",
  Save: "Сохранить",
  "Address, colours and estimate terms →": "Адрес, цвета и условия смет →",
  Client: "Клиент",
  "Job address": "Адрес объекта",
  "Create job and add the plan": "Создать объект и добавить план",
  "Next you’ll pick the plan file: every page of a PDF becomes a floor.": "Дальше выберите файл плана: каждая страница PDF станет этажом.",
  "Make an invite code for each person and text it to them. Technicians see plans, devices, photos and checklists — never prices.":
    "Создайте код приглашения для каждого и отправьте его по SMS. Монтажники видят планы, устройства, фото и чек-листы — но никогда не видят цены.",
  "I work alone — skip": "Работаю без команды — пропустить",
  "Get it on the App Store": "Скачать в App Store",
  "Or scan the code with your iPhone or iPad camera.": "Или наведите камеру iPhone или iPad на код.",
  "The iPhone and iPad app is coming to the App Store. Until then, use this website on any device: on iPhone or iPad, open it in Safari and tap Share → Add to Home Screen.":
    "Приложение для iPhone и iPad скоро появится в App Store. А пока пользуйтесь этим сайтом на любом устройстве: на iPhone или iPad откройте его в Safari и нажмите «Поделиться» → «На экран „Домой“».",
  "Sign in with {email} and the same password. Your jobs sync automatically.": "Войдите с {email} и тем же паролем. Объекты синхронизируются автоматически.",
  "QR code for the App Store page": "QR-код страницы в App Store",
  "Set up your company": "Настройте свою компанию",
  "Everything in {product} belongs to your company: jobs, price list and crew. Your {n}-day free trial starts now.": {
    one: "Всё в {product} принадлежит вашей компании: объекты, прайс-лист и бригада. Бесплатный пробный период на {n} день начинается сейчас.",
    few: "Всё в {product} принадлежит вашей компании: объекты, прайс-лист и бригада. Бесплатный пробный период на {n} дня начинается сейчас.",
    many: "Всё в {product} принадлежит вашей компании: объекты, прайс-лист и бригада. Бесплатный пробный период на {n} дней начинается сейчас.",
  },
  "Your crew sees this, and it’s on the photos you take.": "Его видит ваша бригада, и оно указывается на ваших фото.",
  "Pick one or more. It sets up your device list, price list and checklists. You can change it later in Settings.":
    "Выберите один или несколько. От этого зависят список устройств, прайс-лист и чек-листы. Позже это можно изменить в настройках.",
  "Set up my company": "Настроить компанию",
  "I have an invite code": "У меня есть код приглашения",

  // /welcome (landing page)
  "Pin the plan. Send the quote. Get it signed.": "Отметьте на плане. Отправьте смету. Получите подпись.",
  "{product} is takeoff, quoting and job management for electrical, low-voltage and specialty contractors. Put each device on the floor plan, and the count, the wire and your price come straight from it.":
    "{product} — подсчёт, сметы и управление объектами для подрядчиков по электрике, слаботочным и другим системам. Поставьте каждое устройство на план этажа — подсчёт, кабель и цена получатся прямо из него.",
  "See how it works": "Посмотреть, как это работает",
  "Free for {n} day with every feature. Just looking? {demo}.": {
    one: "{n} день бесплатно, со всеми функциями. Просто присматриваетесь? {demo}.",
    few: "{n} дня бесплатно, со всеми функциями. Просто присматриваетесь? {demo}.",
    many: "{n} дней бесплатно, со всеми функциями. Просто присматриваетесь? {demo}.",
  },
  "One job, from the first walkthrough to the final invoice": "Один объект — от первого обхода до итогового счёта",
  "Each step uses what the last one made, so you never count the same plan twice or type a quote into an invoice.":
    "Каждый шаг использует результат предыдущего, поэтому не нужно дважды считать один план или переписывать смету в счёт.",
  "Pin devices on the plans": "Расставьте устройства на планах",
  "Upload the PDF set or a photo of the drawings. Every page becomes a floor you can pinch, zoom and flip through. Tap a device from your trade’s list and tap where it goes.":
    "Загрузите комплект PDF или фото чертежей. Каждая страница становится этажом, который можно увеличивать и листать. Выберите устройство из списка вашего вида работ и коснитесь места, где оно стоит.",
  "Letters on the plan, like the legend on the drawings": "Буквы на плане, как в условных обозначениях на чертежах",
  "Wire runs drawn back to the panel, rack or closet": "Кабельные трассы до щита, стойки или шкафа",
  "Set the scale once from any known dimension": "Масштаб задаётся один раз по любому известному размеру",
  "Get the count for every floor": "Подсчёт по каждому этажу",
  "Device and wire counts add up as you pin, floor by floor. Wire lengths come out in feet with slack included, and electrical jobs get circuits and a panel schedule.":
    "Количество устройств и кабеля складывается по мере расстановки, этаж за этажом. Длины кабеля считаются в футах с запасом, а для электрики — ещё и цепи и таблица щита.",
  "Counts come only from what’s on the plan": "Подсчёт идёт только по тому, что стоит на плане",
  "Export the count and marked-up sheets as PDF": "Экспорт подсчёта и листов с пометками в PDF",
  "Price it from your price list": "Цены — из вашего прайс-листа",
  "Your material and labor prices, markup and wire by the foot turn the count into a quote. Mark items optional and let the client decide.":
    "Ваши цены на материалы и работу, наценка и стоимость кабеля за фут превращают подсчёт в смету. Отметьте позиции как опции — пусть клиент решит сам.",
  "Starting prices for your trade, all editable": "Стартовые цены для вашего вида работ — все можно изменить",
  "Change the plan and the quote follows": "Меняете план — смета меняется следом",
  "Your client approves on their phone": "Клиент утверждает смету в телефоне",
  "Send the client a link. They read the quote, tick the options they want, sign with a finger and approve. No account or app for them.":
    "Отправьте клиенту ссылку. Он читает смету, отмечает нужные опции, расписывается пальцем и утверждает. Ни аккаунт, ни приложение ему не нужны.",
  "See when it’s opened and when it’s approved": "Видно, когда смету открыли и когда утвердили",
  "The approved options are added to the job": "Утверждённые опции добавляются в объект",
  "Bill the deposit, progress and final": "Счета на аванс, промежуточные и итоговый",
  "Invoices come straight from the approved quote, so nothing is typed twice. Record payments as they come in and see what’s left to collect on every job.":
    "Счета создаются прямо из утверждённой сметы, поэтому ничего не приходится вводить дважды. Отмечайте поступающие оплаты и смотрите, сколько осталось получить по каждому объекту.",
  "Quote and invoice numbering, tax and terms set once": "Нумерация смет и счетов, налог и условия настраиваются один раз",
  "See what’s paid and what’s left on every job": "Видно, что оплачено и что осталось по каждому объекту",
  "Run the job in the field": "Ведите работу на объекте",
  "The crew works from the same plans. Photos with mark-up, checklists and punch lists, tasks with who’s on them, daily logs and files all live on the job.":
    "Бригада работает по тем же планам. Фото с пометками, чек-листы и списки недоделок, задачи с исполнителями, ежедневные отчёты и файлы — всё хранится в объекте.",
  "Photos pinned to the spot on the plan": "Фото привязаны к месту на плане",
  "Daily logs and photo reports ready to send": "Ежедневные отчёты и фотоотчёты готовы к отправке",
  "Your trade’s devices, already on the list": "Устройства вашего вида работ — уже в списке",
  "Pick your trades when you sign up. Each one comes with its own devices, wire or pipe types and checklists, with starting prices you change to yours.":
    "Выберите виды работ при регистрации. У каждого свои устройства, типы кабеля или труб и чек-листы, а стартовые цены вы меняете на свои.",
  "Runs to": "Трассы до",
  "{list} and more": "{list} и другие",
  "The office sees the money. The crew sees the work.": "Офис видит деньги. Бригада видит работу.",
  "Invite your office staff and technicians with a code. Everyone works on the same jobs with their own login, and technician logins hide prices in the app.":
    "Пригласите офисных сотрудников и монтажников по коду. Все работают с одними объектами под своими аккаунтами, а у монтажников цены в приложении скрыты.",
  "Owner and office": "Владелец и офис",
  "Plans, counts, prices, quotes, invoices and settings.": "Планы, подсчёт, цены, сметы, счета и настройки.",
  Technicians: "Монтажники",
  "Plans, devices, photos, checklists, daily logs and their tasks. Prices, quotes and invoices are hidden in the app, and they can’t delete jobs.":
    "Планы, устройства, фото, чек-листы, ежедневные отчёты и свои задачи. Цены, сметы и счета в приложении скрыты, а удалять объекты они не могут.",
  "Kitchen, first floor": "Кухня, первый этаж",
  Office: "Офис",
  "{n} on the plan": "{n} на плане",
  "All set": "Всё установлено",
  "{done} of {total} set": "Установлено {done} из {total}",
  "Quote, invoices and margins": "Смета, счета и маржа",
  "Photos, checklist and today’s tasks": "Фото, чек-лист и задачи на сегодня",
  "No signal in the basement? Keep working.": "Нет связи в подвале? Работайте дальше.",
  "Every job is saved on the iPad or iPhone. Pin devices, take photos and tick checklists with no connection, and it all syncs when you’re back online.":
    "Каждый объект сохраняется на iPad или iPhone. Расставляйте устройства, снимайте фото и отмечайте чек-листы без связи — всё синхронизируется, когда она появится.",
  iPad: "iPad",
  "Walk the site with the plans": "Обход объекта с планами",
  iPhone: "iPhone",
  "Photos, checklists and tasks": "Фото, чек-листы и задачи",
  Web: "Веб",
  "Quotes and invoices at the desk": "Сметы и счета за рабочим столом",
  "Large plan sets": "Большие комплекты планов",
  "Opens fast; pinch, zoom and flip sheets": "Открываются быстро; листы можно увеличивать и листать",
  "The same plan open on an iPad, an iPhone and a laptop": "Один и тот же план открыт на iPad, iPhone и ноутбуке",
  "One price for the company": "Одна цена для всей компании",
  "Every feature, every trade, unlimited jobs. Pay for the people who log in. Try it free for {n} day.": {
    one: "Все функции, все виды работ, объекты без ограничений. Платите за тех, кто входит в систему. Попробуйте бесплатно в течение {n} дня.",
    few: "Все функции, все виды работ, объекты без ограничений. Платите за тех, кто входит в систему. Попробуйте бесплатно в течение {n} дней.",
    many: "Все функции, все виды работ, объекты без ограничений. Платите за тех, кто входит в систему. Попробуйте бесплатно в течение {n} дней.",
  },
  "See pricing": "Посмотреть цены",
  Monthly: "В месяц",
  "includes {n} user": {
    one: "включает {n} пользователя",
    few: "включает {n} пользователей",
    many: "включает {n} пользователей",
  },
  "Each extra user": "Каждый доп. пользователь",
  "a month": "в месяц",
  "A crew of {n}": {
    one: "Бригада из {n} человека",
    few: "Бригада из {n} человек",
    many: "Бригада из {n} человек",
  },
  "Free trial": "Пробный период",
  "{n} day": {
    one: "{n} день",
    few: "{n} дня",
    many: "{n} дней",
  },
  "every feature": "все функции",
  "Prices in USD, plus applicable tax.": "Цены в долларах США, плюс применимые налоги.",
  "Questions contractors ask": "Что спрашивают подрядчики",
  "Do I need internet on site?": "Нужен ли интернет на объекте?",
  "No. Plans, devices, photos and checklists are saved on the iPad or phone and sync when you’re back online.":
    "Нет. Планы, устройства, фото и чек-листы сохраняются на iPad или телефоне и синхронизируются, когда появится связь.",
  "What plans can I use?": "Какие планы можно использовать?",
  "PDF plan sets (every page becomes a floor), photos or scans of printed plans, or a sketch. Set the scale once from any known dimension.":
    "Комплекты планов в PDF (каждая страница становится этажом), фото или сканы бумажных планов, а также эскиз. Масштаб задаётся один раз по любому известному размеру.",
  "Which trades does it work for?": "Для каких видов работ это подходит?",
  "Low voltage and smart home, electrical, fire alarm, HVAC, plumbing, and solar and EV charging. Pick one or several, and add your own devices to any list.":
    "Слаботочные системы и умный дом, электрика, пожарная сигнализация, ОВК, сантехника, солнечные панели и зарядка электромобилей. Выберите один или несколько и добавляйте свои устройства в любой список.",
  "Can my technicians use it without seeing prices?": "Могут ли монтажники работать, не видя цен?",
  "Yes. Technicians get their own login for plans, devices, photos, checklists and tasks. Prices, quotes and invoices are hidden from them in the app.":
    "Да. У монтажников свой аккаунт для планов, устройств, фото, чек-листов и задач. Цены, сметы и счета в приложении от них скрыты.",
  "Does it work with my accounting?": "Работает ли это с моей бухгалтерией?",
  "Quotes, invoices and payments are built into {product}, so you don’t need anything else. You can also export counts, quotes and plan sheets as PDF or CSV.":
    "Сметы, счета и оплаты встроены в {product}, так что больше ничего не нужно. Подсчёты, сметы и листы планов можно также выгрузить в PDF или CSV.",
  "What happens after the {n}-day trial?": {
    one: "Что будет после пробного периода в {n} день?",
    few: "Что будет после пробного периода в {n} дня?",
    many: "Что будет после пробного периода в {n} дней?",
  },
  "Choose a plan to keep going. If you don’t, your jobs stay readable and you can export them any time. See {pricing}.":
    "Чтобы продолжить, выберите тариф. Если не выберете, объекты останутся доступны для чтения и их можно будет выгрузить в любое время. См. {pricing}.",
  pricing: "цены",
  "Is my data private?": "Мои данные защищены?",
  "Each company’s jobs are private to its team, enforced in the database. You can export everything or delete your account from Settings.":
    "Объекты каждой компании видит только её команда — это обеспечивается на уровне базы данных. В настройках можно выгрузить всё или удалить аккаунт.",
  "Bring your next set of plans": "Попробуйте на следующем комплекте планов",
  "Set up your company, upload a plan and send a real quote during the {n}-day trial. Bring the crew in when you’re ready.": {
    one: "Настройте компанию, загрузите план и отправьте настоящую смету за {n} день пробного периода. Бригаду подключите, когда будете готовы.",
    few: "Настройте компанию, загрузите план и отправьте настоящую смету за {n} дня пробного периода. Бригаду подключите, когда будете готовы.",
    many: "Настройте компанию, загрузите план и отправьте настоящую смету за {n} дней пробного периода. Бригаду подключите, когда будете готовы.",
  },
  // /welcome, Northpin redesign: trade strip, steps, features, crew
  "Starting device lists and prices for": "Готовые списки устройств и цены для",
  "Upload the plans": "Загрузите планы",
  "Drop in the PDF set or a photo of the drawings. Every page becomes a floor.":
    "Добавьте комплект PDF или фото чертежей. Каждая страница становится этажом.",
  "Pin every device": "Расставьте устройства",
  "Tap a device from your trade’s list, then tap where it goes on the plan.":
    "Выберите устройство из списка своего вида работ и нажмите на место на плане.",
  "Get the count": "Получите подсчёт",
  "Devices and wire add up per floor as you pin. Nothing is counted twice.":
    "Устройства и кабель считаются по этажам по мере расстановки. Ничего не считается дважды.",
  "Send the quote": "Отправьте смету",
  "Your prices turn the count into a quote the client signs on their phone.":
    "Ваши цены превращают подсчёт в смету, которую клиент подписывает в телефоне.",
  "Bill and build": "Счета и монтаж",
  "Invoice from the approved quote while the crew works from the same plans.":
    "Счета — из утверждённой сметы, а бригада работает по тем же планам.",
  "Count from the plan, floor by floor": "Подсчёт по плану, этаж за этажом",
  "Tap a device, tap the plan. Device and wire counts add up as you pin, with wire lengths in feet and slack included. Electrical jobs also get circuits and a panel schedule.":
    "Выберите устройство, нажмите на план. Количество устройств и кабеля складывается по мере расстановки, длина кабеля — в футах с запасом. Для электрики есть ещё цепи и схема щита.",
  "A quote your client signs on their phone": "Смета, которую клиент подписывает в телефоне",
  "Your material and labor prices, markup and wire by the foot turn the count into a quote. Send the client a link: they tick the options they want, sign with a finger and approve. No account or app for them.":
    "Ваши цены на материалы и работу, наценка и стоимость кабеля за фут превращают подсчёт в смету. Отправьте клиенту ссылку: он отмечает нужные опции, расписывается пальцем и утверждает. Аккаунт и приложение ему не нужны.",
  "Change orders signed the same way as quotes": "Доп. сметы подписываются так же, как сметы",

  // Pictures of the app on /welcome (illustrations; names, sheet numbers and wire types stay as they are)
  "An electrical floor plan with {n} device pinned on it and circuits drawn to the panel. Beside it, the count for the floor and a {total} quote that the client signed and approved on their phone.":
    {
      one: "Электрический план этажа с {n} устройством и цепями, проведёнными до щита. Рядом — подсчёт по этажу и смета на {total}, которую клиент подписал и утвердил в телефоне.",
      few: "Электрический план этажа с {n} устройствами и цепями, проведёнными до щита. Рядом — подсчёт по этажу и смета на {total}, которую клиент подписал и утвердил в телефоне.",
      many: "Электрический план этажа с {n} устройствами и цепями, проведёнными до щита. Рядом — подсчёт по этажу и смета на {total}, которую клиент подписал и утвердил в телефоне.",
    },
  Receptacles: "Розетки",
  "GFCI receptacles": "Розетки с УЗО",
  Switches: "Выключатели",
  "3-way switches": "Проходные выключатели",
  "Recessed lights": "Встраиваемые светильники",
  "Surface fixtures": "Накладные светильники",
  "Smoke alarms": "Дымовые извещатели",
  Job: "Объект",
  Floor: "Этаж",
  "First floor power and lighting": "Первый этаж: питание и освещение",
  Sheet: "Лист",
  "First floor count": "Подсчёт по первому этажу",
  "{n} device": { one: "{n} устройство", few: "{n} устройства", many: "{n} устройств", other: "{n} устройства" },
  "{ft} ft": "{ft} фт",
  "Quote {number}": "Смета {number}",
  "and {n} more line": {
    one: "и ещё {n} строка",
    few: "и ещё {n} строки",
    many: "и ещё {n} строк",
  },
  "Signed by {name}": "Подпись: {name}",
  Approved: "Утверждена",
  Basement: "Подвал",
  "First floor": "Первый этаж",
  "Second floor": "Второй этаж",
  "{n} floor from one PDF": {
    one: "{n} этаж из одного PDF",
    few: "{n} этажа из одного PDF",
    many: "{n} этажей из одного PDF",
  },
  "Sheet {number}": "Лист {number}",
  Viewing: "Открыт",
  "Tap a device, then tap the plan": "Выберите устройство, затем коснитесь плана",
  "Device and wire count": "Подсчёт устройств и кабеля",
  "Updated as you pin": "Обновляется по ходу расстановки",
  Device: "Устройство",
  "1st fl": "1 эт.",
  "2nd fl": "2 эт.",
  Total: "Итого",
  "Panel schedule, {panel}": "Таблица щита {panel}",
  "Kitchen counter receptacles": "Розетки над столешницей",
  "Kitchen and dining lights": "Свет на кухне и в столовой",
  "Laundry and garage": "Прачечная и гараж",
  "From your price list": "Из вашего прайс-листа",
  "{wire} wire": "Кабель {wire}",
  "Optional: under-cabinet lights, {ft} ft": "Опция: подсветка под шкафами, {ft} фт",
  "Markup {pct}%, labor included": "Наценка {pct}%, работа включена",
  "Quote from your company": "Смета от вашей компании",
  "Add under-cabinet lights": "Добавить подсветку под шкафами",
  "Add EV outlet in garage": "Добавить розетку для электромобиля в гараже",
  "Sign here": "Подпишите здесь",
  "Approved by {name}": "Утверждено: {name}",
  Money: "Финансы",
  "Approved quote {total}": "Утверждённая смета {total}",
  "Deposit, 50%": "Аванс, 50%",
  "Progress, rough-in done": "Промежуточный, черновой монтаж",
  Final: "Итоговый",
  Paid: "Оплачен",
  Sent: "Отправлен",
  Draft: "Черновик",
  "Invoice {number}": "Счёт {number}",
  "Left to collect": "Осталось получить",
  "Move box 6 in. left": "Сдвинуть коробку на 6 дюймов влево",
  "Kitchen, island wall": "Кухня, стена у острова",
  "Pinned to {sheet}, tagged rough-in": "Привязано к листу {sheet}, метка «черновой монтаж»",
  "Rough-in checklist": "Чек-лист чернового монтажа",
  "{done} of {total}": "{done} из {total}",
  "Boxes set at 16 in. to center": "Коробки на высоте 16 дюймов по центру",
  "Home runs labelled at the panel": "Линии до щита подписаны",
  "Photo every wall before drywall": "Сфотографировать каждую стену до гипсокартона",
  Task: "Задача",
  "Pull circuits {from} to {to} to {panel}": "Протянуть цепи с {from} по {to} до {panel}",
  "{name}, due Thursday": "{name}, срок — четверг",

  // /pricing
  "One plan for the whole company": "Один тариф для всей компании",
  "Every feature, every trade and unlimited jobs. You pay for the people who log in, and the first {n} day is free.": {
    one: "Все функции, все виды работ и объекты без ограничений. Вы платите за тех, кто входит в систему, а первый {n} день — бесплатно.",
    few: "Все функции, все виды работ и объекты без ограничений. Вы платите за тех, кто входит в систему, а первые {n} дня — бесплатно.",
    many: "Все функции, все виды работ и объекты без ограничений. Вы платите за тех, кто входит в систему, а первые {n} дней — бесплатно.",
  },
  "People who log in": "Сколько человек входит в систему",
  "{n} user": {
    one: "{n} пользователь",
    few: "{n} пользователя",
    many: "{n} пользователей",
  },
  "{n} user, {total} a month": {
    one: "{n} пользователь, {total} в месяц",
    few: "{n} пользователя, {total} в месяц",
    many: "{n} пользователей, {total} в месяц",
  },
  "{price} includes {n} user": {
    one: "В {price} входит {n} пользователь",
    few: "В {price} входят {n} пользователя",
    many: "В {price} входят {n} пользователей",
  },
  "plus {n} extra user at {price}": {
    one: "плюс {n} дополнительный пользователь по {price}",
    few: "плюс {n} дополнительных пользователя по {price}",
    many: "плюс {n} дополнительных пользователей по {price}",
  },
  "a month, plus tax": "в месяц, плюс налоги",
  "Includes {n} user. Each extra user is {price} a month. USD, plus applicable tax.": {
    one: "Включает {n} пользователя. Каждый дополнительный — {price} в месяц. В долларах США, плюс применимые налоги.",
    few: "Включает {n} пользователей. Каждый дополнительный — {price} в месяц. В долларах США, плюс применимые налоги.",
    many: "Включает {n} пользователей. Каждый дополнительный — {price} в месяц. В долларах США, плюс применимые налоги.",
  },
  "You, office staff and technicians each count as one user. Clients never need a login.":
    "Вы, офисные сотрудники и монтажники — каждый считается одним пользователем. Клиентам вход не нужен.",
  "{n} day free. Cancel any time, and your jobs stay yours to export.": {
    one: "{n} день бесплатно. Отменить можно в любое время, а объекты остаются у вас для экспорта.",
    few: "{n} дня бесплатно. Отменить можно в любое время, а объекты остаются у вас для экспорта.",
    many: "{n} дней бесплатно. Отменить можно в любое время, а объекты остаются у вас для экспорта.",
  },
  "Every feature from day one. Set up your company, upload a plan and send a real quote before you decide.":
    "Все функции с первого дня. Настройте компанию, загрузите план и отправьте настоящую смету, прежде чем решить.",
  "Prices stay with the office": "Цены остаются у офиса",
  "Techs get their own login for plans, devices, photos, checklists and tasks. Their logins hide prices, quotes and invoices in the app.":
    "У монтажников свой аккаунт для планов, устройств, фото, чек-листов и задач. Цены, сметы и счета в приложении у них скрыты.",
  "Your data, always": "Ваши данные — всегда ваши",
  "Export every job as a backup file any time: during the trial, after it, or after you cancel.":
    "Выгружайте любой объект в файл резервной копии в любое время: во время пробного периода, после него или после отмены подписки.",
  "Private to your company": "Только для вашей компании",
  "Jobs are visible only to your team, enforced in the database. Delete your account from Settings whenever you like.":
    "Объекты видит только ваша команда — это обеспечивается на уровне базы данных. Удалить аккаунт можно в настройках в любой момент.",
  "Pricing questions": "Вопросы о ценах",
  "Still deciding? {ask} or {demo}.": "Ещё думаете? {ask}. Или: {demo}.",
  "Ask us anything": "Задайте нам вопрос",
  "Can I cancel any time?": "Можно ли отменить подписку в любой момент?",
  "Yes. There’s no contract: cancel from Settings and you won’t be charged again. Your jobs stay readable and exportable.":
    "Да. Договора нет: отмените в настройках, и списаний больше не будет. Объекты останутся доступны для чтения и экспорта.",
  "What happens when the trial ends?": "Что будет, когда закончится пробный период?",
  "After {n} day, add a card to keep working. If you don’t, nothing is deleted: your jobs become read-only until you subscribe.": {
    one: "Через {n} день добавьте карту, чтобы продолжить работу. Если не добавите, ничего не удалится: объекты будут доступны только для чтения, пока вы не оформите подписку.",
    few: "Через {n} дня добавьте карту, чтобы продолжить работу. Если не добавите, ничего не удалится: объекты будут доступны только для чтения, пока вы не оформите подписку.",
    many: "Через {n} дней добавьте карту, чтобы продолжить работу. Если не добавите, ничего не удалится: объекты будут доступны только для чтения, пока вы не оформите подписку.",
  },
  "Who counts as a user?": "Кто считается пользователем?",
  "Anyone with their own login on your team: you, office staff and technicians. {n} is included; each extra person is {price} a month.": {
    one: "Каждый в вашей команде со своим аккаунтом: вы, офисные сотрудники и монтажники. Включён {n} пользователь; каждый следующий — {price} в месяц.",
    few: "Каждый в вашей команде со своим аккаунтом: вы, офисные сотрудники и монтажники. Включено {n} пользователя; каждый следующий — {price} в месяц.",
    many: "Каждый в вашей команде со своим аккаунтом: вы, офисные сотрудники и монтажники. Включено {n} пользователей; каждый следующий — {price} в месяц.",
  },
  "What do technicians see?": "Что видят монтажники?",
  "Plans, devices, wire runs, photos, checklists, daily logs and tasks on every team job. Prices, quotes and invoices are hidden from their logins in the app, and they can’t delete jobs.":
    "Планы, устройства, кабельные трассы, фото, чек-листы, ежедневные отчёты и задачи по всем объектам команды. Цены, сметы и счета в приложении у них скрыты, а удалять объекты они не могут.",
  "Do I need separate accounting software?": "Нужна ли отдельная бухгалтерская программа?",
  "Not for quotes and invoices: quotes, invoices and payments are built in, and counts and quotes export as PDF or CSV for your bookkeeping.":
    "Для смет и счетов — нет: сметы, счета и оплаты встроены, а подсчёты и сметы выгружаются в PDF или CSV для вашего учёта.",
  "Can I export my data?": "Можно ли выгрузить свои данные?",
  "Yes. Settings, then Account, then {export} downloads every job (plans, devices, photos and quotes) as one backup file you can restore into {product} on any device. Counts and quotes also export as PDF and CSV.":
    "Да. «Настройки» → «Аккаунт» → {export} скачивает все объекты (планы, устройства, фото и сметы) одним файлом резервной копии, который можно восстановить в {product} на любом устройстве. Подсчёты и сметы также выгружаются в PDF и CSV.",
  "Export my data": "Экспорт моих данных",
  "Do I pay for the iPad and iPhone apps?": "Нужно ли платить за приложения для iPad и iPhone?",
  "No. One subscription covers the web app and the iPad and iPhone apps for everyone on your team.":
    "Нет. Одна подписка покрывает веб-приложение и приложения для iPad и iPhone для всей вашей команды.",
  "The crew reads it in their language. The client gets English.":
    "Бригада читает на своём языке. Клиент получает английский.",
  "Each person picks English, Spanish, Russian, Ukrainian, Polish, Portuguese, Chinese or Vietnamese, and the choice stays with their login. Plans, checklists, tasks and daily logs read in their language; quotes, invoices and client emails always go out in English.":
    "Каждый выбирает английский, испанский, русский, украинский, польский, португальский, китайский или вьетнамский, и выбор сохраняется в его аккаунте. Планы, чек-листы, задачи и журналы — на его языке; сметы, счета и письма клиентам всегда уходят на английском.",
  "All eight languages work in the web app today, in any computer, tablet or phone browser, and on the iPad and iPhone app.":
    "Все восемь языков уже работают в веб-версии — в браузере компьютера, планшета или телефона — и в приложении для iPad и iPhone.",
  "Can my crew use it in their own language?":
    "Может ли бригада работать на своём языке?",
  "Yes. {product} speaks English, Spanish, Russian, Ukrainian, Polish, Portuguese, Chinese and Vietnamese. Anyone can switch from the menu or the page footer on the web, and the iPad and iPhone app follows the device language. The choice is saved on their login. Quotes, invoices and everything the client sees stay in English.":
    "Да. {product} говорит на английском, испанском, русском, украинском, польском, португальском, китайском и вьетнамском. В веб-версии язык меняется в меню или внизу страницы, а приложение для iPad и iPhone следует языку устройства. Выбор сохраняется в аккаунте. Сметы, счета и всё, что видит клиент, остаются на английском.",
  // Plan card features (src/lib/plans.ts), the 404 page, resending the confirmation email from sign-in
  "Unlimited jobs, plans and devices, for every trade":
    "Объекты, планы и устройства без ограничений, для любого вида работ",
  "Device and wire counts per floor, priced from your price list":
    "Подсчёт устройств и кабеля по этажам, с ценами из вашего прайс-листа",
  "Quotes your client approves and signs on their phone":
    "Сметы, которые клиент утверждает и подписывает в телефоне",
  "Deposit, progress and final invoices, with payments":
    "Счета на аванс, промежуточные и итоговые, с учётом оплат",
  "Photos with mark-up, checklists, tasks, daily logs and files":
    "Фото с пометками, чек-листы, задачи, ежедневные отчёты и файлы",
  "iPad, iPhone and web, works offline and syncs":
    "iPad, iPhone и веб, работает без сети и синхронизируется",
  "Technician logins for field work, without the Money tab, quotes or invoices":
    "Аккаунты монтажников для работы на объекте, без вкладки «Финансы», смет и счетов",
  "Page not found":
    "Страница не найдена",
  "This page doesn’t exist or has moved. Check the address, or carry on from here.":
    "Такой страницы нет или она переехала. Проверьте адрес или продолжите отсюда.",
  "Go to the home page":
    "На главную",
  "Send the confirmation email again":
    "Отправить письмо для подтверждения ещё раз",
  // Claude connector (docs/mcp-connector.md)
  "This link is missing its connection request. Start again from Claude.": "В ссылке нет запроса на подключение. Начните заново в Claude.",
  "This connection request has expired or was already used. Start again from Claude.": "Запрос на подключение истёк или уже использован. Начните заново в Claude.",
  "Northpin only connects to Claude.": "Northpin подключается только к Claude.",
  "Going back to Claude…": "Возвращаемся в Claude…",
  "Connect to Claude": "Подключение к Claude",
  "Connection denied. You can close this page.": "Подключение отклонено. Эту страницу можно закрыть.",
  "An app": "Приложение",
  "Connect {app} to {product}?": "Подключить {app} к {product}?",
  "{app} is asking to use your {product} account. It will return to {host}.": "{app} запрашивает доступ к вашему аккаунту {product}. Затем вы вернётесь на {host}.",
  "What it can do": "Что оно сможет",
  "See your jobs, plans and devices, tasks, photos, daily logs, forms, RFIs and schedule, and (office only) pricing, quotes, invoices and change orders.": "Видеть ваши объекты, планы и устройства, задачи, фото, ежедневные отчёты, формы, запросы (RFI) и график, а для офиса — цены, сметы, счета и доп. сметы.",
  "Change job pricing and create, edit and delete draft quotes for you to review (office only).": "Менять цены по объекту и создавать, править и удалять черновики смет, которые вы проверите (только офис).",
  "Add, update and delete devices on your plans.": "Добавлять, менять и удалять устройства на ваших планах.",
  "Add tasks and daily log notes, and change a job’s status (office only).": "Добавлять задачи и заметки в ежедневный отчёт и менять статус объекта (только офис).",
  "It can’t send or issue documents, change or delete ones already sent, record payments, or delete jobs or photos.": "Оно не может отправлять или выставлять документы, менять или удалять уже отправленные, записывать платежи, удалять объекты или фото.",
  "Prices, quotes and invoices aren’t available to technicians. You can still connect; Claude will see your jobs, plans, tasks and photos and can add devices, tasks and notes.": "Цены, сметы и счета недоступны монтажникам. Подключиться можно: Claude увидит ваши объекты, планы, задачи и фото и сможет добавлять устройства, задачи и заметки.",
  "Signed in as {email} at {company}.": "Вы вошли как {email} в компании {company}.",
  "Use another account": "Войти в другой аккаунт",
  "{product} only connects to Claude. This request goes to {host}, so it can’t be approved.": "{product} подключается только к Claude. Этот запрос ведёт на {host}, поэтому его нельзя одобрить.",
  "You can remove this connection at any time in Settings › Claude.": "Отключить доступ можно в любой момент в Настройки › Claude.",
  "Deny": "Отклонить",
  "Approve": "Разрешить",
};

export default siteAuth;
