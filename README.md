# Portfolio

## Consulter les visites

Dans les variables d’environnement du projet Netlify, saisir `VISITS_ADMIN_PASSWORD` dans **Key** et un mot de passe long et unique dans **Value**. Avec le forfait gratuit, laisser **All scopes** sélectionné. Si Netlify affiche un champ par contexte, saisir le mot de passe dans **Production**. Cliquer sur **Create variable**, puis déployer la version du portfolio qui contient le backoffice. Ouvrir ensuite `/admin/visites` sur le domaine du portfolio et se connecter avec l’identifiant `admin` et ce mot de passe.

Le journal privé présente les ouvertures de l’accueil mois par mois, dans l’ordre chronologique inverse. Il s’ouvre sur le mois en cours. Les boutons **Mois précédent** et **Mois suivant** parcourent les mois disponibles ; le sélecteur permet d’accéder directement à un mois avec **Afficher**. Le nombre de visites du mois est affiché. Chaque ligne indique la date et l’heure à la minute (heure de Paris), le pays estimé et la provenance générale. Un rechargement compte comme une nouvelle ouverture.

Les nouvelles visites sont conservées dans des archives mensuelles, sans la limite globale de 100 entrées. Le changement de mois suit le fuseau Europe/Paris. Les entrées encore présentes dans l’ancien journal restent consultables dans leur mois ; les visites déjà supprimées par l’ancienne limite ne peuvent pas être récupérées. Actualiser la page ou changer l’exclusion du navigateur conserve le mois consulté.

Les visites géolocalisées aux États-Unis et à Singapour sont exclues de l’enregistrement. Les anciennes entrées de ces pays sont masquées dès la lecture. Les visites des autres pays et celles dont le pays est inconnu restent visibles.

Pour ignorer ses propres visites, ouvrir `/admin/visites` sur le domaine utilisé pour consulter le portfolio et cliquer sur **Exclure ce navigateur**. Le réglage s’applique aux prochaines ouvertures depuis ce profil de navigateur et peut être annulé avec **Réinclure ce navigateur**. Un cookie de préférence garde ce choix pendant un an, sauf effacement des cookies. Répéter l’opération pour chaque navigateur ou profil utilisé.

La mesure se fait côté serveur dans une Netlify Edge Function. Le journal ne contient ni nom, ni IP, ni identifiant visiteur, ni URL de provenance complète. Aucun cookie de suivi n’est déposé. Les requêtes de préchargement, les robots reconnus et les requêtes portant le signal Do Not Track ou Global Privacy Control sont ignorés.

En production, Netlify Blobs conserve le journal entre les déploiements. Les aperçus disposent de leur propre journal. Pour essayer le parcours en local, installer les dépendances avec `npm ci`, préparer les fichiers avec `node scripts/prepare-publish.mjs`, définir `VISITS_ADMIN_PASSWORD` dans l’environnement puis lancer `netlify dev`. Visiter l’accueil, puis ouvrir `/admin/visites`.

## Ajouter un projet

Ajouter le projet dans `data/portfolio.json`, placer son image dans `assets/images/`, puis publier les modifications comme d'habitude. Le champ `url` suffit pour identifier une vidéo YouTube ou un jeu Steam : aucun compteur ni identifiant supplémentaire à saisir.

Pour une vidéo YouTube, renseigner également `youtubeChannelName` (par exemple `"Sofyan"`) pour afficher le nom de la chaîne avec l’icône YouTube rouge sous la miniature. Sans ce champ, le nom reste masqué.

- Les statistiques sont récupérées automatiquement pendant chaque déploiement Netlify.
- Le navigateur affiche les derniers chiffres enregistrés, puis récupère les chiffres récents via les fonctions Netlify. Cela inclut les nouveaux projets absents des fichiers de statistiques.
- Le workflow GitHub Actions actualise également les fichiers `data/youtube-views.json` et `data/steam-reviews.json` à chaque modification des projets sur `main` et toutes les heures (selon les délais de GitHub). Le site peut lire ces fichiers directement depuis GitHub, sans attendre un nouveau déploiement.
- Si une vidéo ou un jeu est momentanément inaccessible, les derniers chiffres connus sont conservés et les autres projets continuent à être mis à jour. Un compteur inconnu reste masqué ; les avis Steam à zéro restent masqués comme auparavant.
- Les projets masqués et les liens vers d'autres plateformes sont ignorés lors de l'actualisation des fichiers.

Les vues proviennent du service Return YouTube Dislike déjà utilisé par le site ; leur disponibilité et leur fraîcheur dépendent de ce service. Les avis sont récupérés via l'API publique Steam, toutes langues et tous types d'achat confondus. Aucune clé API supplémentaire n'est nécessaire.

L'automatisation côté serveur nécessite un déploiement Netlify du dépôt avec ses fonctions et sa configuration `netlify.toml`. GitHub Actions doit être activé sur le dépôt. Une simple prévisualisation statique locale utilise les fichiers enregistrés et les copies disponibles sur GitHub.

## Vérifier ou actualiser localement

Avec Node.js 20 ou plus récent :

```sh
npm ci
node --test
node scripts/update-youtube-views.mjs
node scripts/update-steam-reviews.mjs
```

Ces deux dernières commandes sont déjà exécutées automatiquement lors de la publication ; elles ne sont pas nécessaires à chaque ajout de projet.
