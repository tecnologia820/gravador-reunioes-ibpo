// A página do link mora no site do CRM (public/reuniao.html). Aqui só ficou o caminho para os links antigos.
const destino = location.pathname.endsWith('/meus.html') ? '/reunioes/meus.html' : '/reuniao.html';
location.replace(`https://crm.ibpo.com.br${destino}${location.hash}`); // depois do #: é ele que diz qual é a reunião
