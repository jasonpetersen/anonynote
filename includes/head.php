		<meta charset="utf-8">
<?php if (GTM_ID !== '') { ?>
		<!-- Google Tag Manager -->
		<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':
		new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],
		j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src=
		'https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);
		})(window,document,'script','dataLayer',<?php echo json_encode(GTM_ID, JSON_HEX_TAG); ?>);</script>
		<!-- End Google Tag Manager -->
<?php } ?>
		<title><?php echo PAGETITLE; ?></title>
		<meta name="description" content="<?php echo PAGEDESC; ?>">
		<meta name="viewport" content="width=device-width, initial-scale=1.0">
		<meta name="apple-mobile-web-app-capable" content="yes">
		<meta name="author" content="Jason Petersen">
		<link rel="preconnect" href="https://fonts.googleapis.com">
		<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
		<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Atkinson+Hyperlegible+Next:ital,wght@0,200..800;1,200..800&display=swap">
		<meta property="og:title" content="<?php echo PAGETITLE; ?>">
		<meta property="og:description" content="<?php echo PAGEDESC; ?>">
		<meta property="og:url" content="<?php echo ESCAPEDURL; ?>">
		<meta property="og:type" content="website">
		<meta property="og:site_name" content="<?php echo $locale["core"]["app_name"]; ?>">
		<meta property="og:image" content="<?php echo THISDOMAIN; ?>/img/site-image.png">
		<meta name="twitter:card" content="summary_large_image">
		<meta name="twitter:title" content="<?php echo PAGETITLE; ?>">
		<meta name="twitter:description" content="<?php echo PAGEDESC; ?>">
		<meta name="twitter:image" content="<?php echo THISDOMAIN; ?>/img/site-image.png">
		<link rel="apple-touch-icon" sizes="180x180" href="/favicons/apple-touch-icon.png" />
		<link rel="icon" type="image/png" href="/favicons/favicon-96x96.png" sizes="96x96" />
		<link rel="icon" type="image/svg+xml" href="/favicons/favicon.svg" />
		<link rel="shortcut icon" href="/favicons/favicon.ico" />
		<link rel="manifest" href="/site.webmanifest">
		<meta name="apple-mobile-web-app-title" content="<?php echo $locale["core"]["app_name"]; ?>">
		<meta name="application-name" content="<?php echo $locale["core"]["app_name"]; ?>">
		<meta name="theme-color" content="#0099cc">
