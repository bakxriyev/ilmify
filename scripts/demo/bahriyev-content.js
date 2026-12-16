// Demo LMS content for "Bahriyev Learning Center": five Pre-intermediate lessons that follow the
// topics and grammar of the course book's contents page (1A-2A). Every text, sentence and question
// here is written for this demo; nothing is copied from the book.
// Task formats are the ones lms/grader.ts checks: mcq_single, mcq_multi, tfng, gap_fill,
// drag_words, short_answer, matching, ordering, writing, speaking.

const UNITS = [
  {
    code: '1A',
    title: 'Life stories',
    subtitle: 'Vocabulary: common phrases · Grammar: review of verb forms and questions',
    theme: 'green',
    words: [
      ['married', 'turmush qurgan', 'having a husband or wife', 'My older sister is married and lives in Bukhara.'],
      ['unemployed', 'ishsiz', 'without a job', 'He was unemployed for three months last year.'],
      ['degree', 'oliy ma’lumot diplomi', 'what you get when you finish university', 'She has a degree in economics.'],
      ['celebrity', 'mashhur inson', 'a famous person', 'Many celebrities live in big cities.'],
      ['chef', 'oshpaz', 'a professional cook in a restaurant', 'The chef makes the best plov in town.'],
      ['recipe', 'retsept', 'instructions for cooking a dish', 'My grandmother never writes her recipes down.'],
      ['ingredients', 'masalliqlar', 'the foods you use to make a dish', 'Fresh ingredients make food taste better.'],
      ['campaign', 'kampaniya, harakat', 'planned activities to change something', 'The school started a campaign for healthy lunches.'],
    ],
    exercises: [
      {
        title: 'Vocabulary: Common phrases',
        skill: 'vocabulary',
        instructions: 'Is each phrase about family, work, free time or study?',
        tasks: [
          {
            type: 'matching',
            title: 'Family, work, free time or study?',
            content: {
              items: [
                { text: 'be married', answer: 0 },
                { text: 'work for a small company', answer: 1 },
                { text: 'play video games', answer: 2 },
                { text: 'have a degree', answer: 3 },
                { text: 'have two brothers', answer: 0 },
                { text: 'work at the weekends', answer: 1 },
                { text: 'go to concerts', answer: 2 },
                { text: 'study another language', answer: 3 },
              ],
              options: ['Family', 'Work', 'Free time', 'Study'],
              options_title: 'Topics',
              reuse: true,
            },
          },
          {
            type: 'mcq_single',
            title: 'Choose the right word',
            content: {
              questions: [
                { text: 'My cousin is ___ . He is looking for a job.', options: ['unemployed', 'married', 'retired'], answer: 0 },
                { text: 'She works for a big ___ in Tashkent.', options: ['company', 'degree', 'recipe'], answer: 0 },
                { text: 'I chat to my friends ___ every evening.', options: ['online', 'at work', 'by bus'], answer: 0 },
                { text: 'He has a ___ in computer science.', options: ['degree', 'celebrity', 'campaign'], answer: 0 },
              ],
            },
          },
        ],
      },
      {
        title: 'Grammar: Verb forms',
        skill: 'grammar',
        instructions: 'Present Simple, Present Continuous, Past Simple or be going to?',
        tasks: [
          {
            type: 'mcq_single',
            title: 'Which verb form is it?',
            content: {
              questions: [
                { text: 'Malika is studying for her exams at the moment.', options: ['Present Simple', 'Present Continuous', 'Past Simple', 'be going to'], answer: 1 },
                { text: 'Javohir lives with his parents.', options: ['Present Simple', 'Present Continuous', 'Past Simple', 'be going to'], answer: 0 },
                { text: 'We moved to Samarkand in 2019.', options: ['Present Simple', 'Present Continuous', 'Past Simple', 'be going to'], answer: 2 },
                { text: 'They are going to open a new café next year.', options: ['Present Simple', 'Present Continuous', 'Past Simple', 'be going to'], answer: 3 },
                { text: 'I didn’t watch TV last night.', options: ['Present Simple', 'Present Continuous', 'Past Simple', 'be going to'], answer: 2 },
              ],
            },
          },
          {
            type: 'gap_fill',
            title: 'Write the verb in the correct form',
            content: {
              text:
                'Aziz {lives} (live) in Tashkent. He {works} (work) in a bank, but at the moment he {is studying|’s studying|\'s studying} (study) English in the evenings. Last year he {visited} (visit) London for the first time. Next summer he {is going to|’s going to|\'s going to} (go) travel to Canada.',
              word_limit: 3,
            },
          },
        ],
      },
      {
        title: 'Grammar: Questions',
        skill: 'grammar',
        instructions: 'Question word + auxiliary + subject + verb.',
        tasks: [
          {
            type: 'ordering',
            title: 'Put the words in order',
            content: {
              questions: [
                { parts: ['Where', 'does', 'your sister', 'work?'] },
                { parts: ['What', 'are you', 'reading', 'at the moment?'] },
                { parts: ['When', 'did you', 'start', 'this course?'] },
                { parts: ['Are you', 'going to', 'travel', 'this summer?'] },
              ],
            },
          },
          {
            type: 'mcq_single',
            title: 'Choose the question word',
            content: {
              questions: [
                { text: '___ do you go to the gym? — Twice a week.', options: ['How often', 'How long', 'How much'], answer: 0 },
                { text: '___ did you live in Fergana? — For five years.', options: ['How long', 'How often', 'Which'], answer: 0 },
                { text: '___ is your new phone? — About three million sum.', options: ['How much', 'How many', 'Whose'], answer: 0 },
                { text: '___ instrument can you play? — The piano.', options: ['Which', 'Who', 'Where'], answer: 0 },
                { text: '___ did you learn English? — Because I want to study abroad.', options: ['Why', 'When', 'What'], answer: 0 },
              ],
            },
          },
        ],
      },
      {
        title: 'Reading: A chef with a dream',
        skill: 'reading',
        instructions: 'Read the profile and answer the questions.',
        passage:
          'Dilnoza Karimova is one of the best-known chefs in Uzbekistan. She grew up in Samarkand, where her grandmother taught her to cook when she was eight. She studied economics at university, but she didn’t like working in an office, so in 2015 she opened a small café in Tashkent.\n\nToday the café is famous for its fresh, simple food. Dilnoza goes to the bazaar every morning to choose the ingredients herself. In 2020 she made her first TV series, “Dilnoza’s Kitchen”, and it was on TV every Sunday for two years.\n\nAt the moment Dilnoza is writing her first cookbook with fifty family recipes. She is also going to start a campaign for healthy school lunches next spring. In her free time she plays the dutar and goes cycling with her two sons.',
        tasks: [
          {
            type: 'tfng',
            title: 'True, False or Not given?',
            content: {
              variant: 'tfng',
              questions: [
                { text: 'Dilnoza learned to cook from her grandmother.', answer: 'T' },
                { text: 'She studied cooking at university.', answer: 'F' },
                { text: 'Her café has more than twenty tables.', answer: 'NG' },
                { text: 'Her TV series was on TV every Sunday.', answer: 'T' },
                { text: 'She has two daughters.', answer: 'F' },
              ],
            },
          },
          {
            type: 'short_answer',
            title: 'Answer in no more than three words',
            content: {
              word_limit: 3,
              questions: [
                { text: 'Which city did Dilnoza grow up in?', answers: ['Samarkand', 'in Samarkand'] },
                { text: 'Where does she go every morning?', answers: ['the bazaar', 'to the bazaar', 'bazaar'] },
                { text: 'Which instrument does she play?', answers: ['the dutar', 'dutar'] },
              ],
            },
          },
        ],
      },
      {
        title: 'Writing: A short profile',
        skill: 'writing',
        tasks: [
          {
            type: 'writing',
            title: 'Write a profile of someone you know',
            content: {
              prompt:
                'Write a short profile (about 80 words) of a person you know well: a friend, a relative or a teacher.\n\nSay:\n• where they live and what they do\n• what they are doing these days\n• something important they did in the past\n• what they are going to do in the future\n\nUse the Present Simple, Present Continuous, Past Simple and be going to.',
              min_words: 60,
            },
          },
        ],
      },
      {
        title: 'Speaking: About me',
        skill: 'speaking',
        tasks: [
          {
            type: 'speaking',
            title: 'Talk about yourself',
            content: {
              prompt: 'Talk about yourself for one minute.\n\nYou should say:\n• who is in your family\n• what you do (work or study)\n• what you do in your free time\nand explain what you are going to do next year.',
              seconds: 60,
            },
          },
        ],
      },
    ],
  },

  {
    code: '1B',
    title: 'Super commuters',
    subtitle: 'Vocabulary: collocations with work, questions about travel · Grammar: subject questions',
    theme: 'purple',
    words: [
      ['commute', 'ishga qatnamoq', 'to travel to work or school every day', 'I commute to Tashkent by train.'],
      ['commuter', 'har kuni qatnovchi', 'a person who commutes', 'The morning train is full of commuters.'],
      ['journey', 'yo‘l, safar', 'the time and distance you travel', 'My journey to work takes forty minutes.'],
      ['traffic jam', 'tirbandlik', 'a long line of cars that cannot move', 'We were in a traffic jam for an hour.'],
      ['multinational', 'xalqaro kompaniya', 'a company that works in many countries', 'She works for a multinational.'],
      ['volunteer', 'ko‘ngilli', 'a person who works without pay', 'Volunteers help at the city hospital.'],
      ['factory', 'zavod, fabrika', 'a building where things are made', 'My father works in a car factory.'],
      ['timetable', 'jadval', 'a list of times for buses, trains or lessons', 'Check the bus timetable before you go.'],
    ],
    exercises: [
      {
        title: 'Vocabulary: Work collocations',
        skill: 'vocabulary',
        instructions: 'work for, work in, work with or work as?',
        tasks: [
          {
            type: 'drag_words',
            title: 'Complete the text',
            content: {
              text:
                'My family all work in different places. My uncle works {for} an airline as a pilot. My aunt works {in} a hospital, and she works {with} disabled people. My cousin works {as} a teacher in a primary school, and my brother works {in} a factory near Chirchiq.',
              distractors: ['on', 'to', 'at the'],
            },
          },
          {
            type: 'matching',
            title: 'Questions about travel',
            content: {
              items: [
                { text: 'How do you get to work?', answer: 0 },
                { text: 'How long does it take?', answer: 1 },
                { text: 'How much does it cost?', answer: 2 },
                { text: 'What time do you leave home?', answer: 3 },
                { text: 'Do you like your journey?', answer: 4 },
              ],
              options: ['By metro and then on foot.', 'About forty-five minutes.', 'Three thousand sum a day.', 'At half past seven.', 'Not really, it’s very crowded.'],
              options_title: 'Answers',
              reuse: false,
            },
          },
        ],
      },
      {
        title: 'Grammar: Subject questions',
        skill: 'grammar',
        instructions: 'When who/what is the subject, we don’t use do, does or did.',
        tasks: [
          {
            type: 'mcq_single',
            title: 'Choose the correct question',
            content: {
              questions: [
                { text: 'Who ___ you to school every day?', options: ['drives', 'does drive', 'drive'], answer: 0 },
                { text: 'Who ___ you meet at the station yesterday?', options: ['did', 'does', '—'], answer: 0 },
                { text: 'What ___ in the city centre last night?', options: ['happened', 'did happen', 'happens did'], answer: 0 },
                { text: 'How many people ___ in your office?', options: ['work', 'do work', 'does work'], answer: 0 },
                { text: 'What ___ you usually ___ on the train?', options: ['do / do', 'does / do', '— / does'], answer: 0 },
              ],
            },
          },
          {
            type: 'mcq_multi',
            title: 'Two correct questions',
            content: {
              questions: [
                { text: 'Which TWO questions are correct?', options: ['Who lives next door?', 'Who does live next door?', 'Who do you live with?', 'Who you live with?'], answers: [0, 2] },
                { text: 'Which TWO questions are correct?', options: ['What makes you happy?', 'What does make you happy?', 'What did you buy?', 'What you bought?'], answers: [0, 2] },
              ],
            },
          },
        ],
      },
      {
        title: 'Grammar practice: Travel questions',
        skill: 'grammar',
        tasks: [
          {
            type: 'ordering',
            title: 'Build the question',
            content: {
              questions: [
                { parts: ['How long', 'does it', 'take you', 'to get to work?'] },
                { parts: ['Who', 'takes', 'the children', 'to school?'] },
                { parts: ['How much', 'do you', 'spend on travel', 'a week?'] },
                { parts: ['Which', 'bus', 'goes to', 'the airport?'] },
              ],
            },
          },
          {
            type: 'gap_fill',
            title: 'Write one word',
            content: {
              text: '{Who} works in your office? — Ten people.\nWhat {does} your brother do? — He’s an engineer.\nHow {long} is your journey? — About an hour.\nWhat time {did} you leave home this morning? — At seven.',
              word_limit: 1,
            },
          },
        ],
      },
      {
        title: 'Reading: Three commuters',
        skill: 'reading',
        instructions: 'Read about three people and their journeys.',
        passage:
          'BEKZOD lives in Chirchiq and works for an engineering company in Tashkent. He takes the 6.40 train every morning and the journey takes about an hour. “I read or listen to podcasts on the train, so the time goes quickly,” he says.\n\nNILUFAR is a nurse in a children’s hospital. She lives only four kilometres from work, so she cycles every day, even in winter. “It’s cheaper than a taxi and I never get stuck in traffic jams,” she says.\n\nRUSTAM works for a multinational in Almaty, but his family lives in Tashkent. He flies to Almaty every Monday and comes home on Friday evening. “It’s tiring, but I see my family every weekend,” he explains. He spends about two million sum a month on flights.',
        tasks: [
          {
            type: 'matching',
            title: 'Who …?',
            content: {
              items: [
                { text: 'travels to another country for work', answer: 2 },
                { text: 'uses the time on the journey to learn', answer: 0 },
                { text: 'never gets stuck in traffic', answer: 1 },
                { text: 'works with children', answer: 1 },
                { text: 'spends the most money on travel', answer: 2 },
              ],
              options: ['Bekzod', 'Nilufar', 'Rustam'],
              options_title: 'People',
              reuse: true,
            },
          },
          {
            type: 'short_answer',
            title: 'Short answers',
            content: {
              word_limit: 3,
              questions: [
                { text: 'How long is Bekzod’s train journey?', answers: ['about an hour', 'an hour', 'one hour', '1 hour'] },
                { text: 'How far does Nilufar live from work?', answers: ['four kilometres', '4 kilometres', '4 km', 'four km'] },
                { text: 'On which day does Rustam fly to Almaty?', answers: ['Monday', 'on Monday', 'every Monday', 'Mondays'] },
              ],
            },
          },
        ],
      },
      {
        title: 'Writing: My journey',
        skill: 'writing',
        tasks: [
          {
            type: 'writing',
            title: 'Describe your journey to school or work',
            content: {
              prompt: 'Write about 80 words about your journey to school or work.\n\n• How do you get there?\n• How long does it take and how much does it cost?\n• What do you do on the way?\n• What do you like and dislike about it?',
              min_words: 60,
            },
          },
        ],
      },
      {
        title: 'Speaking: Jobs I know',
        skill: 'speaking',
        tasks: [
          {
            type: 'speaking',
            title: 'Describe a person’s job',
            content: {
              prompt: 'Describe the job of someone you know.\n\nYou should say:\n• who the person is\n• who they work for or where they work\n• how they get to work\nand explain whether you would like to do this job.',
              seconds: 90,
            },
          },
        ],
      },
    ],
  },

  {
    code: '1C',
    title: 'Time off',
    subtitle: 'Vocabulary: free time activities · Grammar: frequency adverbs and expressions',
    theme: 'navy',
    words: [
      ['yoga', 'yoga', 'exercises for the body and mind', 'My mother does yoga every morning.'],
      ['volleyball', 'voleybol', 'a ball game for two teams over a net', 'We play volleyball on the beach in summer.'],
      ['gym', 'sport zali', 'a place with machines for exercise', 'I go to the gym three times a week.'],
      ['festival', 'festival, bayram', 'a big event with music, food or films', 'The Silk and Spices festival is in Bukhara.'],
      ['art gallery', 'san’at galereyasi', 'a building where you can see paintings', 'There is a new art gallery near the park.'],
      ['chess', 'shaxmat', 'a board game for two players', 'My grandfather taught me to play chess.'],
      ['hardly ever', 'deyarli hech qachon', 'almost never', 'I hardly ever watch TV.'],
      ['occasionally', 'vaqti-vaqti bilan', 'sometimes, but not often', 'We occasionally eat out on Fridays.'],
    ],
    exercises: [
      {
        title: 'Vocabulary: do, play, go or go to?',
        skill: 'vocabulary',
        instructions: 'go + -ing activities · play + ball games and games · go to + places and events · do + gym activities',
        tasks: [
          {
            type: 'matching',
            title: 'Match the activity to the verb',
            content: {
              items: [
                { text: 'yoga', answer: 0 },
                { text: 'chess', answer: 1 },
                { text: 'cycling', answer: 2 },
                { text: 'concerts', answer: 3 },
                { text: 'table tennis', answer: 1 },
                { text: 'swimming', answer: 2 },
                { text: 'judo', answer: 0 },
                { text: 'the cinema', answer: 3 },
                { text: 'basketball', answer: 1 },
                { text: 'museums', answer: 3 },
              ],
              options: ['do', 'play', 'go', 'go to'],
              options_title: 'Verbs',
              reuse: true,
            },
          },
        ],
      },
      {
        title: 'Grammar: Frequency adverbs and expressions',
        skill: 'grammar',
        instructions: 'Adverbs go after be and before other verbs. Expressions usually go at the end.',
        tasks: [
          {
            type: 'mcq_single',
            title: 'Choose the correct sentence',
            content: {
              questions: [
                { text: 'Choose the correct sentence.', options: ['She is never late.', 'She never is late.', 'Never she is late.'], answer: 0 },
                { text: 'Choose the correct sentence.', options: ['I go usually to the gym after work.', 'I usually go to the gym after work.', 'I go to the gym usually after work.'], answer: 1 },
                { text: 'Choose the correct sentence.', options: ['We play twice a week football.', 'We twice a week play football.', 'We play football twice a week.'], answer: 2 },
                { text: 'Which adverb means “almost never”?', options: ['occasionally', 'hardly ever', 'often'], answer: 1 },
                { text: 'Which is the most often?', options: ['once a month', 'every couple of weeks', 'three times a week'], answer: 2 },
              ],
            },
          },
          {
            type: 'ordering',
            title: 'Make sentences',
            content: {
              questions: [
                { parts: ['I', 'sometimes', 'go running', 'on Sundays.'] },
                { parts: ['My parents', 'are', 'always', 'at home in the evening.'] },
                { parts: ['We', 'go to', 'the theatre', 'once or twice a year.'] },
                { parts: ['Sardor', 'hardly ever', 'plays', 'video games.'] },
              ],
            },
          },
        ],
      },
      {
        title: 'Reading: How Tashkent relaxes',
        skill: 'reading',
        instructions: 'Read the article about a free time survey.',
        passage:
          'Last month our magazine asked 500 people in Tashkent how they spend their free time. The results were quite surprising.\n\nThe most popular activity was not watching TV but walking in parks: 64% of people said they walk in a park at least once a week. Only 30% watch TV every day, and young people under 25 hardly ever watch it at all; they prefer video sites on their phones.\n\nSport is also popular. Football is still number one for men, but more and more women do yoga or go to the gym — 22% go two or three times a week. Chess is coming back too: on Saturday mornings you can see people of all ages playing chess in Navoi Park.\n\nCulture is less popular. Most people go to the theatre or an art gallery only once or twice a year, but festivals are a different story: 45% of the people in the survey went to at least one music or food festival last year.',
        tasks: [
          {
            type: 'tfng',
            title: 'True, False or Not given?',
            content: {
              variant: 'tfng',
              questions: [
                { text: 'Watching TV was the most popular activity.', answer: 'F' },
                { text: 'People under 25 often watch TV.', answer: 'F' },
                { text: 'More women go to the gym than five years ago.', answer: 'NG' },
                { text: 'People play chess in Navoi Park on Saturdays.', answer: 'T' },
                { text: 'Nearly half of the people went to a festival last year.', answer: 'T' },
              ],
            },
          },
          {
            type: 'short_answer',
            title: 'Find the numbers',
            content: {
              word_limit: 2,
              questions: [
                { text: 'How many people answered the survey?', answers: ['500', 'five hundred'] },
                { text: 'What percentage of people walk in a park every week?', answers: ['64%', '64', '64 percent'] },
                { text: 'What percentage watch TV every day?', answers: ['30%', '30', '30 percent'] },
              ],
            },
          },
        ],
      },
      {
        title: 'Writing: My free time',
        skill: 'writing',
        tasks: [
          {
            type: 'writing',
            title: 'Sentences about my free time',
            content: {
              prompt: 'Write 6–8 sentences about what you do in your free time.\n\nUse at least four frequency words: always, usually, often, sometimes, occasionally, hardly ever, never, once a week, twice a month, every Saturday…',
              min_words: 50,
            },
          },
        ],
      },
      {
        title: 'Speaking: A free time survey',
        skill: 'speaking',
        tasks: [
          {
            type: 'speaking',
            title: 'My weekend',
            content: {
              prompt: 'Describe a typical weekend for you.\n\nYou should say:\n• what you usually do on Saturday and Sunday\n• who you spend time with\n• one thing you never do at the weekend\nand explain which free time activity you would like to try.',
              seconds: 90,
            },
          },
        ],
      },
    ],
  },

  {
    code: '1D',
    title: 'Small talk',
    subtitle: 'Real World: starting conversations, ending conversations',
    theme: 'orange',
    words: [
      ['neighbour', 'qo‘shni', 'a person who lives near you', 'Our neighbour is a doctor.'],
      ['colleague', 'hamkasb', 'a person you work with', 'I had lunch with my colleagues.'],
      ['whereabouts', 'qayerda (aniq)', 'in what part of a place', 'Whereabouts in Fergana do you live?'],
      ['get together', 'uchrashmoq', 'to meet socially', 'We should get together next week.'],
      ['business card', 'vizitka', 'a small card with your name and job', 'He gave me his business card.'],
      ['guest', 'mehmon', 'a person you invite to your home or party', 'There were forty guests at the party.'],
      ['introduce', 'tanishtirmoq', 'to tell people each other’s names', 'Let me introduce you to my brother.'],
      ['catch up', 'yangiliklarni gaplashmoq', 'to talk about what happened since you last met', 'Let’s meet for coffee and catch up.'],
    ],
    exercises: [
      {
        title: 'Real World: Starting conversations',
        skill: 'vocabulary',
        instructions: 'Why do we ask each question?',
        tasks: [
          {
            type: 'matching',
            title: 'Match the question to the reason',
            content: {
              items: [
                { text: 'Do you know Sardor?', answer: 0 },
                { text: 'Whereabouts in Fergana?', answer: 1 },
                { text: 'Didn’t we meet at Aziza’s birthday?', answer: 2 },
                { text: 'What do you do?', answer: 3 },
                { text: 'How do you two know each other?', answer: 0 },
                { text: 'Do you live near here?', answer: 1 },
                { text: 'You’re a lawyer, aren’t you?', answer: 3 },
              ],
              options: ['people you know now', 'where people are from or live', 'meeting people in the past', 'people’s jobs'],
              options_title: 'Reasons',
              reuse: true,
            },
          },
          {
            type: 'mcq_single',
            title: 'Choose the best answer',
            content: {
              questions: [
                { text: '“Are you a friend of Malika’s?”', options: ['Yes, we were at school together.', 'Yes, I’m a friend.', 'No, I’m Malika.'], answer: 0 },
                { text: '“Where are you from?”', options: ['From the station.', 'I’m from Namangan, originally.', 'I’m fine, thanks.'], answer: 1 },
                { text: '“What do you do?”', options: ['I’m doing my homework.', 'I’m a pharmacist.', 'I do it every day.'], answer: 1 },
                { text: '“Didn’t we meet last summer?”', options: ['Yes, at Javlon’s wedding!', 'Yes, I meet you.', 'No, I don’t.'], answer: 0 },
              ],
            },
          },
        ],
      },
      {
        title: 'Real World: Ending conversations',
        skill: 'grammar',
        instructions: 'Phrases we use to finish a conversation politely.',
        tasks: [
          {
            type: 'drag_words',
            title: 'Complete the phrases',
            content: {
              text: 'A: It was very nice to {meet} you. B: You too.\nA: We {should} get together sometime. B: Yes, that’s a good idea.\nA: Nice {talking} to you. B: And you.\nA: {See} you later, maybe. B: Yes, see you.\nA: It’s {great} to see you again. B: You too!',
              distractors: ['must', 'speak', 'Look'],
            },
          },
          {
            type: 'mcq_multi',
            title: 'Two good endings',
            content: {
              questions: [
                { text: 'Which TWO can you say when you leave a party?', options: ['It was nice meeting you.', 'Do you know Bobur?', 'Let’s keep in touch.', 'Where are you from?'], answers: [0, 2] },
              ],
            },
          },
        ],
      },
      {
        title: 'Reading: At Kamola’s party',
        skill: 'reading',
        instructions: 'Read the conversation and answer the questions.',
        passage:
          'TIMUR: Hi, I don’t think we’ve met. I’m Timur.\nSHAHLO: Hi, Timur. I’m Shahlo. Are you a friend of Kamola’s?\nTIMUR: Yes, we work together. We’re both engineers at the airport. How do you know her?\nSHAHLO: We were at university together in Samarkand.\nTIMUR: Oh, really? Whereabouts in Samarkand do you live?\nSHAHLO: I don’t live there now. I moved to Tashkent two years ago. I’m a dentist.\nTIMUR: Didn’t you work at the clinic on Amir Temur Street?\nSHAHLO: Yes, that’s right! I was there for a year.\nTIMUR: I knew it! You checked my teeth last March. Here’s my business card — we should get together for coffee with Kamola.\nSHAHLO: That’s a great idea. Nice talking to you, Timur.',
        tasks: [
          {
            type: 'tfng',
            title: 'True, False or Not given?',
            content: {
              variant: 'tfng',
              questions: [
                { text: 'Timur and Kamola are colleagues.', answer: 'T' },
                { text: 'Shahlo still lives in Samarkand.', answer: 'F' },
                { text: 'Shahlo is married.', answer: 'NG' },
                { text: 'Timur was Shahlo’s patient.', answer: 'T' },
              ],
            },
          },
          {
            type: 'short_answer',
            title: 'Short answers',
            content: {
              word_limit: 2,
              questions: [
                { text: 'What is Timur’s job?', answers: ['engineer', 'an engineer'] },
                { text: 'When did Shahlo move to Tashkent?', answers: ['two years ago', '2 years ago'] },
                { text: 'What does Timur give Shahlo?', answers: ['business card', 'his business card', 'a business card'] },
              ],
            },
          },
        ],
      },
      {
        title: 'Writing: A conversation at a party',
        skill: 'writing',
        tasks: [
          {
            type: 'writing',
            title: 'Write a short conversation',
            content: {
              prompt: 'Two people meet at a friend’s party. They don’t know each other.\n\nWrite their conversation (about 70 words). Use at least three questions to start the conversation and one phrase to end it.',
              min_words: 50,
            },
          },
        ],
      },
      {
        title: 'Speaking: Role-play',
        skill: 'speaking',
        tasks: [
          {
            type: 'speaking',
            title: 'Meet a new person',
            content: {
              prompt: 'Imagine you are at a party and you meet a new person. Record what you say.\n\n• introduce yourself\n• ask where they are from and what they do\n• find one thing you have in common\n• end the conversation politely',
              seconds: 60,
            },
          },
        ],
      },
    ],
  },

  {
    code: '2A',
    title: 'Beginnings',
    subtitle: 'Vocabulary: past time phrases · Grammar: Past Simple',
    theme: 'green',
    words: [
      ['be born', 'tug‘ilmoq', 'to start your life', 'My grandfather was born in 1950.'],
      ['grow up', 'o‘sib-ulg‘aymoq', 'to change from a child to an adult', 'I grew up in a small village.'],
      ['become', 'bo‘lmoq (aylanmoq)', 'to start to be something', 'She became a doctor at 26.'],
      ['develop', 'ishlab chiqmoq', 'to make something new over time', 'They developed a new app.'],
      ['secret', 'sir, maxfiy', 'something other people don’t know', 'The recipe is a family secret.'],
      ['success', 'muvaffaqiyat', 'getting what you wanted to do', 'The new shop was a big success.'],
      ['sell', 'sotmoq', 'to give something for money', 'He sold his company in 2010.'],
      ['ago', 'oldin', 'before now', 'We moved here three years ago.'],
    ],
    exercises: [
      {
        title: 'Vocabulary: Past time phrases',
        skill: 'vocabulary',
        instructions: 'in, on, at, last or ago?',
        tasks: [
          {
            type: 'drag_words',
            title: 'Complete the sentences',
            content: {
              text: 'I started school {in} 2014.\nMy brother was born {on} 3rd May.\nWe moved to this flat two years {ago}.\nI went to Bukhara {last} summer.\nThe film started {at} eight o’clock.',
              distractors: ['since', 'next'],
            },
          },
          {
            type: 'mcq_single',
            title: 'Which is the most recent?',
            content: {
              questions: [
                { text: 'Which is the most recent?', options: ['the day before yesterday', 'yesterday afternoon', 'last week'], answer: 1 },
                { text: 'Which is the longest time ago?', options: ['in the 1990s', 'in 2010', 'ten years ago'], answer: 0 },
                { text: 'Which phrase is correct?', options: ['in last month', 'last month', 'on last month'], answer: 1 },
              ],
            },
          },
        ],
      },
      {
        title: 'Grammar: Past Simple',
        skill: 'grammar',
        instructions: 'Regular verbs end in -ed. Irregular verbs have their own forms.',
        tasks: [
          {
            type: 'gap_fill',
            title: 'Write the Past Simple',
            content: {
              text:
                'Akmal Rahimov {was} (be) born in Namangan in 1961. His father {died} (die) when he was twelve, so he {started} (start) work in a bakery. He {learned|learnt} (learn) to bake bread from the old baker, and in 1995 he {opened} (open) his own bakery. At first it {didn’t make|did not make|didn\'t make} (not make) much money.',
              word_limit: 3,
            },
          },
          {
            type: 'mcq_single',
            title: 'Questions and negatives',
            content: {
              questions: [
                { text: '___ you go to the party last night?', options: ['Did', 'Were', 'Do'], answer: 0 },
                { text: 'She ___ at home yesterday — she was at work.', options: ['wasn’t', 'didn’t', 'weren’t'], answer: 0 },
                { text: 'We ___ the bus because we got up late.', options: ['didn’t catch', 'not caught', 'didn’t caught'], answer: 0 },
                { text: 'Where ___ you born?', options: ['were', 'did', 'was'], answer: 0 },
                { text: 'I ___ swim when I was five, but now I can.', options: ['couldn’t', 'didn’t can', 'can’t'], answer: 0 },
              ],
            },
          },
          {
            type: 'mcq_multi',
            title: 'Regular or irregular?',
            content: {
              questions: [
                { text: 'Which TWO verbs are irregular?', options: ['become → became', 'visit → visited', 'sell → sold', 'travel → travelled'], answers: [0, 2] },
                { text: 'Which TWO Past Simple forms are correct?', options: ['buyed', 'bought', 'maked', 'made'], answers: [1, 3] },
              ],
            },
          },
        ],
      },
      {
        title: 'Grammar practice: Past Simple questions',
        skill: 'grammar',
        tasks: [
          {
            type: 'ordering',
            title: 'Build the question',
            content: {
              questions: [
                { parts: ['When', 'did', 'you start', 'learning English?'] },
                { parts: ['Where', 'were', 'your parents', 'born?'] },
                { parts: ['What', 'did you', 'have', 'for breakfast?'] },
                { parts: ['Who', 'gave you', 'that', 'present?'] },
              ],
            },
          },
        ],
      },
      {
        title: 'Reading: The baker from Namangan',
        skill: 'reading',
        instructions: 'Read the story of a small business that became famous.',
        passage:
          'Akmal Rahimov was born in Namangan in 1961. His father died when Akmal was twelve, so he started work in a bakery to help his mother. The old baker taught him everything about bread, and Akmal spent ten years developing his own recipe for soft, round non with sesame seeds. He never told anyone the secret.\n\nIn 1995 he opened a tiny bakery near the bazaar. People loved his bread, and soon there was a queue every morning. In 2004 he opened a second bakery in Tashkent, and by 2015 there were 40 “Non Uyi” bakeries in eight cities.\n\nAkmal didn’t stop working when he became rich. He visited every bakery once a month and tasted the bread himself. In 2019 he sold the company to an international food group for a lot of money, but he still bakes bread at home every Friday for his grandchildren.',
        tasks: [
          {
            type: 'tfng',
            title: 'True, False or Not given?',
            content: {
              variant: 'tfng',
              questions: [
                { text: 'Akmal started work because his family needed money.', answer: 'T' },
                { text: 'He learned to bake from his father.', answer: 'F' },
                { text: 'His first bakery was near the bazaar.', answer: 'T' },
                { text: 'He sold the company to his son.', answer: 'F' },
                { text: 'His grandchildren want to become bakers.', answer: 'NG' },
              ],
            },
          },
          {
            type: 'short_answer',
            title: 'Short answers',
            content: {
              word_limit: 3,
              questions: [
                { text: 'How old was Akmal when his father died?', answers: ['twelve', '12'] },
                { text: 'When did he open his first bakery?', answers: ['1995', 'in 1995'] },
                { text: 'How many bakeries were there in 2015?', answers: ['40', 'forty'] },
              ],
            },
          },
        ],
      },
      {
        title: 'Writing: How it began',
        skill: 'writing',
        tasks: [
          {
            type: 'writing',
            title: 'The story of a beginning',
            content: {
              prompt: 'Write about 90 words about how something started: a famous company, a family business, or an important event in your life.\n\nUse the Past Simple and at least three past time phrases (in 2010, two years ago, last summer…).',
              min_words: 70,
            },
          },
        ],
      },
      {
        title: 'Speaking: An important day',
        skill: 'speaking',
        tasks: [
          {
            type: 'speaking',
            title: 'Describe an important day',
            content: {
              prompt: 'Describe an important day in your life.\n\nYou should say:\n• when it was\n• where you were and who you were with\n• what happened\nand explain why this day was important to you.',
              seconds: 120,
            },
          },
        ],
      },
    ],
  },
];

// The rest of the course plan: lesson codes and topics from the contents page, no homework yet.
// The admin fills these in later from the LMS page.
const OUTLINE = [
  ['2B', 'How we met', 'Vocabulary: relationships · Grammar: Past Continuous'],
  ['2C', 'Coincidences', 'Vocabulary: adjectives, connecting words · Grammar: Past Continuous questions'],
  ['2D', 'Internet dating', 'Real World: finding things in common'],
  ['3A', 'Getting qualified', 'Vocabulary: employment · Grammar: have to / had to'],
  ['3B', 'Job-hunting', 'Vocabulary: looking for a job · Grammar: Present Continuous and Present Simple'],
  ['3C', 'What a job!', 'Vocabulary: word building, noun endings'],
  ['3D', 'I’m really sorry', 'Real World: apologies, reasons and promises'],
  ['4A', 'Lookalikes', 'Vocabulary: types of film · Grammar: Present Perfect for life experiences'],
];

module.exports = { UNITS, OUTLINE };
