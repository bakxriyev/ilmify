/* Four questions a topic, from easy to open. The room's number walks through them, so everyone sees the same one. */
const T = `
Getting to know each other|What do your friends call you, and why?|What is one thing people are often surprised to learn about you?|How has learning English changed you?|What would you like to be doing in five years?
Hometown|What do you like most about the place where you live?|Where would you take a visitor on their first day?|How has your neighbourhood changed since you were a child?|What would you change about your town if you were its mayor?
Food|What did you eat yesterday that you really enjoyed?|Which dish from your country should everyone try?|Would you rather cook at home or eat out? Why?|How do you think people will eat fifty years from now?
Free time|What do you usually do when you have a free evening?|Is there a hobby you gave up? What happened?|Do you prefer spending free time alone or with others?|Is doing nothing a waste of time?
Friends|How did you meet your best friend?|What makes someone a good friend?|Have you ever lost touch with a friend? What happened?|Can online friends be as close as friends you meet every day?
Travel|What is the best trip you have ever had?|Do you plan every detail or decide on the way?|Which country would you live in for a year, and why?|Does travelling really change people?
School days|Which subject do you enjoy most, and why?|Tell me about a teacher you will always remember.|What is something useful that school never teaches?|Should exams be replaced with projects?
Phones|What is the first thing you check on your phone in the morning?|Could you live without your phone for a week?|At what age should a child get a first phone?|Do phones bring people closer or push them apart?
Music|What have you been listening to lately?|Does music help you study or get in the way?|Which song reminds you of a special moment?|Why do people feel so strongly about their favourite music?
Films and series|What is the last film you would recommend?|Do you watch in English? With subtitles or without?|Which character are you most like?|Is it better to read the book or see the film first?
Books|What are you reading, or what was the last thing you read?|Which book should everyone in your class read?|Paper or screen: which do you prefer?|Why do some people stop reading after school?
Sport|Which sport do you enjoy playing or watching?|Have you ever won a competition? How did it feel?|What do team sports teach people?|Are top athletes paid too much?
Family|Who are you closest to in your family?|What is a tradition your family keeps?|What did your parents do differently from their own parents?|What makes a family strong?
Weekend|What is your perfect Saturday?|What did you do last weekend?|Do you prefer busy or quiet weekends?|Would a four-day working week be good for everyone?
Weather and seasons|Which season suits you best?|What do you do on a rainy day?|Does the weather change your mood?|How is the climate changing where you live?
Shopping|What was the last thing you bought for yourself?|Do you shop online or go to the bazaar?|Have you ever regretted buying something?|Do adverts really influence you?
Dream job|What did you want to be when you were little?|What job would you do even for a small salary?|Is it more important to earn well or to love your work?|Which jobs will disappear in your lifetime?
Money|Are you a saver or a spender?|What would you do with a million dollars?|Should schools teach children about money?|Can money make a person happy?
Health|What do you do to stay healthy?|How many hours do you sleep, and is it enough?|What is the hardest healthy habit to keep?|Who is responsible for our health: us or the government?
Big city, small town|Would you rather live in a city or a village?|What do people in cities miss?|What makes a street feel friendly?|What will cities look like in 2070?
Animals|Do you have a pet, or would you like one?|Which animal best describes your personality?|Should animals be kept in zoos?|What can people learn from animals?
Transport|How do you usually get around?|Tell me about a journey that went wrong.|How would you solve the traffic in your city?|Would you ride in a car without a driver?
Celebrations|Which holiday do you look forward to most?|What is the best present you have ever received?|Describe a wedding in your country to a foreigner.|Do people spend too much on celebrations?
Learning English|Why are you learning English?|What is the hardest part of English for you?|What trick helps you remember new words?|Will people still learn languages when phones can translate?
Success|Who do you know that is really successful?|What are you proud of this year?|Is talent more important than hard work?|What does success mean to you?
Mistakes|What is a funny mistake you have made in English?|Are you afraid of making mistakes?|What is the most useful mistake you ever made?|Should people forgive more easily?
Social media|Which app takes most of your time?|What do you never post online?|Do influencers have a good influence?|Would the world be better without likes?
Childhood|What game did you play most as a child?|What were you afraid of?|What did you get in trouble for?|Do children today have a better childhood than you did?
Inventions|Which invention could you not live without?|What would you like someone to invent?|Has technology made life easier or busier?|Which invention did more harm than good?
Artificial intelligence|Do you use AI for studying? How?|When is using AI cheating?|Would you trust a robot doctor?|What should people always do themselves?
Nature|Where do you go when you want fresh air?|What do you do to look after the environment?|Is it our job or the government’s job to protect nature?|What would you say to someone who does not believe in climate change?
Helping others|When did someone last help you?|Have you ever volunteered?|Is it easier to help a stranger or a relative?|Do kind people have an easier life?
Time|Are you an early bird or a night owl?|Are you usually early, on time or late?|What do you waste most time on?|If you had one more hour every day, how would you use it?
Would you rather|Would you rather read minds or be invisible?|Would you rather live in the past or in the future?|Would you rather be famous or rich?|Would you rather speak ten languages or play ten instruments?
Leadership|Have you ever been the leader of a group?|What makes a good boss?|Are leaders born or made?|Which leader from history would you like to meet?
Advice|What is the best advice you have ever been given?|Who do you ask when you have a problem?|What would you tell yourself three years ago?|Why is it hard to follow good advice?
`.trim().split('\n').map((l) => l.split('|'));

export function question(n) {
  const i = Math.floor(n / 4) % T.length;
  return { topic: T[i][0], text: T[i][1 + (n % 4)] };
}
